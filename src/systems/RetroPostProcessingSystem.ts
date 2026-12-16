import * as THREE from 'three'
import { logger, LogModule } from './Logger'
import type { GodRaySystem } from './GodRaySystem'

/**
 * Retro Post-Processing System
 * Applies Sega Saturn-style aesthetic: pixelation, color quantization, dithering, flat shading
 */
export class RetroPostProcessingSystem {
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.Camera
  private renderTarget: THREE.WebGLRenderTarget
  private retroPass: THREE.ShaderMaterial
  private retroQuad: THREE.Mesh
  private retroScene: THREE.Scene
  private orthoCamera: THREE.OrthographicCamera
  private fallbackToDirectRender: boolean = false
  private godRays: GodRaySystem | null = null
  
  // Configuration
  private config = {
    enabled: true,
    pixelSize: 2.0,        // Lower = more pixelated (1.0 = very pixelated, 4.0 = less)
    colorLevels: 8.0,      // Number of color quantization levels (4-16 typical)
    ditheringEnabled: true,
    ditherAmount: 0.3,     // Dithering intensity (0.0-1.0)
    contrast: 1.15,        // Contrast boost (kept mild — the tonal curve below sets the final range)
    saturation: 1.1,       // Saturation boost
    resolutionScale: 0.75, // Downsample resolution (0.5 = half res, 1.0 = full)
    // Edge detection settings
    edgeThickness: 1.5,         // Edge thickness multiplier
    edgeIntensity: 0.8,         // Edge opacity (0.0-1.0)
    edgeColor: new THREE.Color(0x000000), // Edge color (default black)
    depthEdgeThreshold: 0.01,   // Depth edge sensitivity (0.0 = off)
    normalEdgeThreshold: 0.3,   // Normal edge sensitivity (0.0 = off)
    // Tonal range: large light/dark masses are held inside [blackFloor, whiteCeiling]
    // on a soft toe/shoulder curve (hue preserved). Only local accents reach the
    // extremes, and only in their own direction: a highlight (brighter than its
    // neighbourhood) may reach pure white, a core shadow (darker) pure black.
    blackFloor: 0.02,           // was 0.08: the lifted floor read as a milky veil
    whiteCeiling: 0.95,
    accentThreshold: 0.22,      // Luminance gap vs. neighbourhood that counts as an accent
    accentRadius: 3.0,          // Neighbourhood radius in render-target pixels (small = thin accents)
    // Output: the scene renders linear into the target, so tone mapping and
    // the sRGB encode happen here (three skips both for render targets).
    toneMapping: true,          // ACES filmic
    exposure: 0.85,
    outputSRGB: true
  }
  
  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    this.renderer = renderer
    this.scene = scene
    this.camera = camera
    
    // Create render target with downsampled resolution
    const { width, height } = this.getRenderTargetSize()
    
    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,  // Pixelated look
      magFilter: THREE.NearestFilter,  // Pixelated look
      format: THREE.RGBAFormat,
      // Half float keeps highlights above 1.0 for the tone curve
      type: THREE.HalfFloatType,
    })
    // Scene depth for the god-ray pass
    this.renderTarget.depthTexture = new THREE.DepthTexture(width, height)
    
    // Create retro post-processing shader
    this.retroPass = this.createRetroShader()
    
    // Create fullscreen quad for post-processing
    const quadGeometry = new THREE.PlaneGeometry(2, 2)
    this.retroQuad = new THREE.Mesh(quadGeometry, this.retroPass)
    this.retroScene = new THREE.Scene()
    this.retroScene.add(this.retroQuad)
    
    // Reusable orthographic camera for post-processing quad
    this.orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    
    logger.info(LogModule.SYSTEM, 'Retro Post-Processing System initialized (Sega Saturn style)')
  }
  
  /**
   * Create the retro post-processing shader
   */
  private createRetroShader(): THREE.ShaderMaterial {
    // Load shaders
    const vertexShader = `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `
    
    const fragmentShader = `
      uniform sampler2D tDiffuse;
      uniform vec2 uResolution;
      uniform float uTime;
      uniform float uPixelSize;
      uniform float uColorLevels;
      uniform float uDitheringEnabled;
      uniform float uDitherAmount;
      uniform float uContrast;
      uniform float uSaturation;
      uniform float uBlackFloor;
      uniform float uWhiteCeiling;
      uniform float uAccentThreshold;
      uniform float uAccentRadius;
      uniform sampler2D tRays;
      uniform float uRaysOn;
      uniform float uToneMapping;
      uniform float uExposure;
      uniform float uOutputSRGB;

      // ACES filmic (Narkowicz fit) and the sRGB transfer function
      vec3 acesFilm(vec3 x) {
        return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
      }
      vec3 linearToSRGB(vec3 c) {
        c = max(c, 0.0);
        return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
      }
      // Linear scene colour -> display colour (everything below grades in display space)
      vec3 toDisplay(vec3 c) {
        c *= uExposure;
        if (uToneMapping > 0.5) c = acesFilm(c);
        if (uOutputSRGB > 0.5) c = linearToSRGB(c);
        return clamp(c, 0.0, 1.0);
      }
      vec3 sceneAt(vec2 uv) {
        vec3 c = texture2D(tDiffuse, uv).rgb;
        if (uRaysOn > 0.5) c += texture2D(tRays, uv).rgb;
        return toDisplay(c);
      }
      
      varying vec2 vUv;
      
      const vec3 LUMA = vec3(0.299, 0.587, 0.114);
      
      float localMeanLuma(vec2 uv, vec2 r) {
        float sum = 0.0;
        sum += dot(sceneAt(uv + vec2( r.x, 0.0)), LUMA);
        sum += dot(sceneAt(uv + vec2(-r.x, 0.0)), LUMA);
        sum += dot(sceneAt(uv + vec2(0.0,  r.y)), LUMA);
        sum += dot(sceneAt(uv + vec2(0.0, -r.y)), LUMA);
        sum += dot(sceneAt(uv + r * 0.7071), LUMA);
        sum += dot(sceneAt(uv - r * 0.7071), LUMA);
        sum += dot(sceneAt(uv + vec2(r.x, -r.y) * 0.7071), LUMA);
        sum += dot(sceneAt(uv + vec2(-r.x, r.y) * 0.7071), LUMA);
        return sum * 0.125;
      }
      
      // Dithering pattern (Bayer 4x4)
      float ditherPattern(vec2 coord) {
        int x = int(mod(coord.x, 4.0));
        int y = int(mod(coord.y, 4.0));
        
        // Bayer 4x4 matrix
        float bayer[16];
        bayer[0] = 0.0 / 16.0;  bayer[1] = 8.0 / 16.0;  bayer[2] = 2.0 / 16.0;  bayer[3] = 10.0 / 16.0;
        bayer[4] = 12.0 / 16.0; bayer[5] = 4.0 / 16.0;  bayer[6] = 14.0 / 16.0; bayer[7] = 6.0 / 16.0;
        bayer[8] = 3.0 / 16.0;  bayer[9] = 11.0 / 16.0; bayer[10] = 1.0 / 16.0; bayer[11] = 9.0 / 16.0;
        bayer[12] = 15.0 / 16.0; bayer[13] = 7.0 / 16.0; bayer[14] = 13.0 / 16.0; bayer[15] = 5.0 / 16.0;
        
        return bayer[y * 4 + x];
      }
      
      // Soft toe/shoulder tone curve: luminance mapped into [lo, hi], easing into
      // both limits; chroma preserved by scaling rgb, channels capped at hi.
      vec3 toneRange(vec3 c, float lo, float hi) {
        float l = clamp(dot(c, LUMA), 0.0, 1.0);
        float curve = mix(l, l * l * (3.0 - 2.0 * l), 0.5);
        float target = mix(lo, hi, curve);
        vec3 scaled = l > 1e-4 ? c * (target / l) : vec3(target);
        return clamp(scaled, vec3(0.0), vec3(hi));
      }

      // Quantize/posterize color
      vec3 quantizeColor(vec3 color, float levels) {
        return floor(color * levels) / levels;
      }
      
      // Pixelate coordinates
      vec2 pixelate(vec2 uv, vec2 resolution, float pixelSize) {
        vec2 pixelScale = resolution / pixelSize;
        return floor(uv * pixelScale) / pixelScale;
      }
      
      void main() {
        // Pixelate the UV coordinates
        vec2 pixelatedUv = pixelate(vUv, uResolution, uPixelSize);
        
        // Sample the scene (+ sun shafts), tone-mapped and sRGB-encoded
        vec4 color = vec4(sceneAt(pixelatedUv), 1.0);
        float srcLuma = dot(color.rgb, LUMA);
        
        // Apply contrast
        color.rgb = (color.rgb - 0.5) * uContrast + 0.5;
        
        // Apply saturation
        float gray = dot(color.rgb, vec3(0.299, 0.587, 0.114));
        color.rgb = mix(vec3(gray), color.rgb, uSaturation);
        
        // Quantize/posterize colors
        color.rgb = quantizeColor(color.rgb, uColorLevels);
        
        // Apply dithering (can be hard-disabled)
        if (uDitheringEnabled > 0.5) {
          vec2 ditherCoord = gl_FragCoord.xy;
          float dither = ditherPattern(ditherCoord) - 0.5;
          color.rgb += dither * uDitherAmount / uColorLevels;
        }
        
        // Clamp to valid range
        color.rgb = clamp(color.rgb, 0.0, 1.0);
        
        // Tonal range: masses stay inside [floor, ceiling]; accents may open the range
        // only on their own side — highlights toward white, core shadows toward black.
        float meanLuma = localMeanLuma(pixelatedUv, uAccentRadius / uResolution);
        float diff = srcLuma - meanLuma;
        float highlight = smoothstep(uAccentThreshold, uAccentThreshold * 2.0, diff);
        float coreShadow = smoothstep(uAccentThreshold, uAccentThreshold * 2.0, -diff);
        vec3 graded = color.rgb;
        color.rgb = toneRange(graded, uBlackFloor, uWhiteCeiling);
        color.rgb = mix(color.rgb, toneRange(graded, uBlackFloor, 1.0), highlight);
        color.rgb = mix(color.rgb, toneRange(graded, 0.0, uWhiteCeiling), coreShadow);
        
        gl_FragColor = color;
      }
    `
    
    return new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
        uTime: { value: 0 },
        uPixelSize: { value: this.config.pixelSize },
        uColorLevels: { value: this.config.colorLevels },
        uDitheringEnabled: { value: this.config.ditheringEnabled ? 1.0 : 0.0 },
        uDitherAmount: { value: this.config.ditherAmount },
        uContrast: { value: this.config.contrast },
        uSaturation: { value: this.config.saturation },
        uEdgeThickness: { value: this.config.edgeThickness },
        uEdgeIntensity: { value: this.config.edgeIntensity },
        uEdgeColor: { value: this.config.edgeColor },
        uDepthEdgeThreshold: { value: this.config.depthEdgeThreshold },
        uNormalEdgeThreshold: { value: this.config.normalEdgeThreshold },
        uBlackFloor: { value: this.config.blackFloor },
        uWhiteCeiling: { value: this.config.whiteCeiling },
        uAccentThreshold: { value: this.config.accentThreshold },
        uAccentRadius: { value: this.config.accentRadius },
        tRays: { value: null },
        uRaysOn: { value: 0 },
        uToneMapping: { value: 1 },
        uExposure: { value: 1 },
        uOutputSRGB: { value: 1 }
      },
      vertexShader,
      fragmentShader
    })
  }
  
  /**
   * Render with retro post-processing
   * @param camera Optional camera override (for player camera switching)
   */
  public render(camera?: THREE.Camera): void {
    const currentCamera = camera || this.camera
    
    if (!this.config.enabled || this.fallbackToDirectRender) {
      // Render normally without post-processing
      this.renderer.render(this.scene, currentCamera)
      return
    }
    
    try {
      // Update uniforms
      this.retroPass.uniforms.uTime.value = performance.now() * 0.001
      this.retroPass.uniforms.uResolution.value.set(
        this.renderTarget.width,
        this.renderTarget.height
      )
      this.retroPass.uniforms.uPixelSize.value = this.config.pixelSize
      this.retroPass.uniforms.uColorLevels.value = this.config.colorLevels
      this.retroPass.uniforms.uDitheringEnabled.value = this.config.ditheringEnabled ? 1.0 : 0.0
      this.retroPass.uniforms.uDitherAmount.value = this.config.ditherAmount
      this.retroPass.uniforms.uContrast.value = this.config.contrast
      this.retroPass.uniforms.uSaturation.value = this.config.saturation
      this.retroPass.uniforms.uEdgeThickness.value = this.config.edgeThickness
      this.retroPass.uniforms.uEdgeIntensity.value = this.config.edgeIntensity
      this.retroPass.uniforms.uEdgeColor.value.copy(this.config.edgeColor)
      this.retroPass.uniforms.uDepthEdgeThreshold.value = this.config.depthEdgeThreshold
      this.retroPass.uniforms.uNormalEdgeThreshold.value = this.config.normalEdgeThreshold
      this.retroPass.uniforms.uBlackFloor.value = this.config.blackFloor
      this.retroPass.uniforms.uWhiteCeiling.value = this.config.whiteCeiling
      this.retroPass.uniforms.uAccentThreshold.value = this.config.accentThreshold
      this.retroPass.uniforms.uAccentRadius.value = this.config.accentRadius
      this.retroPass.uniforms.uToneMapping.value = this.config.toneMapping ? 1 : 0
      this.retroPass.uniforms.uExposure.value = this.config.exposure
      this.retroPass.uniforms.uOutputSRGB.value = this.config.outputSRGB ? 1 : 0
      
      const oldRenderTarget = this.renderer.getRenderTarget()
      
      // Render scene to render target (downsampled)
      this.renderer.setRenderTarget(this.renderTarget)
      this.renderer.clear()
      this.renderer.render(this.scene, currentCamera)
      
      // Sun shafts from the scene depth + sun shadow map (¼ res)
      const rays = this.godRays && this.renderTarget.depthTexture
        ? this.godRays.render(this.renderer, this.renderTarget.depthTexture, this.renderTarget.width, this.renderTarget.height, currentCamera)
        : false
      this.retroPass.uniforms.tRays.value = rays ? this.godRays!.texture : null
      this.retroPass.uniforms.uRaysOn.value = rays ? 1 : 0

      // Set the render target texture for post-processing
      this.retroPass.uniforms.tDiffuse.value = this.renderTarget.texture
      
      // Render post-processed quad to screen
      this.renderer.setRenderTarget(null)
      this.renderer.clear()
      this.renderer.render(this.retroScene, this.orthoCamera)
      
      // Restore previous render target
      this.renderer.setRenderTarget(oldRenderTarget)
    } catch (error) {
      this.fallbackToDirectRender = true
      this.renderer.setRenderTarget(null)
      logger.warn(LogModule.SYSTEM, `Retro post-processing fallback to direct render: ${error}`)
      this.renderer.render(this.scene, currentCamera)
    }
  }

  private getRenderTargetSize(): { width: number; height: number } {
    return {
      width: Math.max(Math.floor(window.innerWidth * this.config.resolutionScale), 1),
      height: Math.max(Math.floor(window.innerHeight * this.config.resolutionScale), 1)
    }
  }
  
  /**
   * Handle window resize
   */
  public handleResize(): void {
    const { width, height } = this.getRenderTargetSize()
    
    this.renderTarget.setSize(width, height)
    this.retroPass.uniforms.uResolution.value.set(width, height)
    this.fallbackToDirectRender = false
  }

  public forceReset(reason: string): void {
    this.handleResize()
    this.renderer.setRenderTarget(null)
    this.fallbackToDirectRender = false
    logger.info(LogModule.SYSTEM, `Retro post-processing reset: ${reason}`)
  }
  
  /** Sun-shaft pass composited before tone mapping. */
  public setGodRays(godRays: GodRaySystem | null): void {
    this.godRays = godRays
  }

  public setExposure(exposure: number): void {
    this.config.exposure = Math.max(0.05, exposure)
  }

  public setToneMapping(on: boolean): void {
    this.config.toneMapping = on
  }

  public setOutputSRGB(on: boolean): void {
    this.config.outputSRGB = on
  }

  /**
   * Enable/disable retro effects
   */
  public setEnabled(enabled: boolean): void {
    this.config.enabled = enabled
    logger.info(LogModule.SYSTEM, `Retro post-processing ${enabled ? 'enabled' : 'disabled'}`)
  }
  
  /**
   * Set pixel size (lower = more pixelated)
   */
  public setPixelSize(size: number): void {
    this.config.pixelSize = Math.max(1.0, size)
  }
  
  /**
   * Set color quantization levels
   */
  public setColorLevels(levels: number): void {
    this.config.colorLevels = Math.max(2, Math.floor(levels))
  }
  
  /**
   * Set dithering amount
   */
  public setDitherAmount(amount: number): void {
    this.config.ditherAmount = Math.max(0, Math.min(1, amount))
  }

  /**
   * Enable/disable dithering overlay entirely.
   */
  public setDitheringEnabled(enabled: boolean): void {
    this.config.ditheringEnabled = enabled
  }
  
  /**
   * Set resolution scale (lower = more pixelated)
   */
  public setResolutionScale(scale: number): void {
    this.config.resolutionScale = Math.max(0.25, Math.min(1.0, scale))
    this.handleResize()
  }
  
  /**
   * Set edge detection parameters
   */
  public setEdgeThickness(thickness: number): void {
    this.config.edgeThickness = Math.max(0, thickness)
  }
  
  public setEdgeIntensity(intensity: number): void {
    this.config.edgeIntensity = Math.max(0, Math.min(1, intensity))
  }
  
  public setEdgeColor(color: THREE.Color): void {
    this.config.edgeColor.copy(color)
  }
  
  public setDepthEdgeThreshold(threshold: number): void {
    this.config.depthEdgeThreshold = Math.max(0, threshold)
  }
  
  public setNormalEdgeThreshold(threshold: number): void {
    this.config.normalEdgeThreshold = Math.max(0, threshold)
  }

  public setContrast(contrast: number): void {
    this.config.contrast = Math.max(0.5, Math.min(2, contrast))
  }

  public setSaturation(saturation: number): void {
    this.config.saturation = Math.max(0, Math.min(2, saturation))
  }

  public setTonalRange(blackFloor: number, whiteCeiling: number): void {
    this.config.blackFloor = Math.max(0, Math.min(0.5, blackFloor))
    this.config.whiteCeiling = Math.max(0.5, Math.min(1, whiteCeiling))
  }

  public setAccentDetection(threshold: number, radius: number): void {
    this.config.accentThreshold = Math.max(0.01, threshold)
    this.config.accentRadius = Math.max(1, radius)
  }
  
  /**
   * Get current configuration
   */
  public getConfig() {
    return { ...this.config }
  }
  
  /**
   * Dispose resources
   */
  public dispose(): void {
    this.renderTarget.dispose()
    this.retroPass.dispose()
    this.retroQuad.geometry.dispose()
  }
}

