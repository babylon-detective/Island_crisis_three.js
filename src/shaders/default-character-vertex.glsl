// ============================================================================
// Character Vertex Shader — lightweight cel-shaded characters
// Uses the common shadow-coordinate uniforms (lighting-vertex chunk) so
// characters receive sun / spotlight shadows.
// Supports skeletal animation (skinning) for SkinnedMesh objects.
// ============================================================================

#include ./common/lighting-vertex.glsl

#ifdef USE_SHADOWMAP
  #if NUM_DIR_LIGHT_SHADOWS > 0
    varying vec4 vDirectionalShadowCoord[NUM_DIR_LIGHT_SHADOWS];
  #endif
  #if NUM_SPOT_LIGHT_SHADOWS > 0
    varying vec4 vSpotLightShadowCoord[NUM_SPOT_LIGHT_SHADOWS];
  #endif
#endif

// ---------- Skinning declarations ------------------------------------------
// Three.js adds #define USE_SKINNING and declares skinIndex/skinWeight
// attributes in the shader prefix for SkinnedMesh objects.
// We declare the uniforms and helper function here.
#ifdef USE_SKINNING
  uniform mat4 bindMatrix;
  uniform mat4 bindMatrixInverse;
  uniform highp sampler2D boneTexture;

  mat4 getBoneMatrix( const in float i ) {
    int size = textureSize( boneTexture, 0 ).x;
    int j = int( i ) * 4;
    int x = j % size;
    int y = j / size;
    vec4 v1 = texelFetch( boneTexture, ivec2( x, y ), 0 );
    vec4 v2 = texelFetch( boneTexture, ivec2( x + 1, y ), 0 );
    vec4 v3 = texelFetch( boneTexture, ivec2( x + 2, y ), 0 );
    vec4 v4 = texelFetch( boneTexture, ivec2( x + 3, y ), 0 );
    return mat4( v1, v2, v3, v4 );
  }
#endif

varying vec3 vNormal;
varying vec3 vWorldPosition;
varying vec3 vViewPosition;
varying vec2 vUv;

void main() {
  vUv = uv;

  vec3 transformed   = position;
  vec3 objectNormal   = normal;

  // ---------- Apply bone transforms if skinned ----------------------------
  #ifdef USE_SKINNING
    mat4 boneMatX = getBoneMatrix( skinIndex.x );
    mat4 boneMatY = getBoneMatrix( skinIndex.y );
    mat4 boneMatZ = getBoneMatrix( skinIndex.z );
    mat4 boneMatW = getBoneMatrix( skinIndex.w );

    // Skin position
    vec4 skinVertex = bindMatrix * vec4( transformed, 1.0 );
    vec4 skinned  = vec4( 0.0 );
    skinned += boneMatX * skinVertex * skinWeight.x;
    skinned += boneMatY * skinVertex * skinWeight.y;
    skinned += boneMatZ * skinVertex * skinWeight.z;
    skinned += boneMatW * skinVertex * skinWeight.w;
    transformed = ( bindMatrixInverse * skinned ).xyz;

    // Skin normal
    mat4 skinMatrix  = mat4( 0.0 );
    skinMatrix += skinWeight.x * boneMatX;
    skinMatrix += skinWeight.y * boneMatY;
    skinMatrix += skinWeight.z * boneMatZ;
    skinMatrix += skinWeight.w * boneMatW;
    skinMatrix  = bindMatrixInverse * skinMatrix * bindMatrix;
    objectNormal = ( skinMatrix * vec4( objectNormal, 0.0 ) ).xyz;
  #endif

  // World-space normal (lights are world-space)
  vNormal = normalize( mat3( modelMatrix ) * objectNormal );

  vec4 worldPos  = modelMatrix * vec4( transformed, 1.0 );
  vWorldPosition = worldPos.xyz;

  // Shadow coords, offset along the normal to avoid self-shadow acne
  #ifdef USE_SHADOWMAP
    vec4 shadowWorldPos = worldPos + vec4( vNormal * 0.04, 0.0 );
    #if NUM_DIR_LIGHT_SHADOWS > 0
      vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * shadowWorldPos;
    #endif
    #if NUM_SPOT_LIGHT_SHADOWS > 0
      vSpotLightShadowCoord[0] = spotLightMatrix[0] * shadowWorldPos;
    #endif
  #endif

  vec4 mvPos     = modelViewMatrix * vec4( transformed, 1.0 );
  vViewPosition  = -mvPos.xyz;          // camera-space position (toward camera)

  gl_Position    = projectionMatrix * mvPos;
}
