// Shader imports - Vite will handle these as modules
import oceanVertexShaderRaw from './shaders/ocean-vertex.glsl'
import oceanFragmentShaderRaw from './shaders/ocean-fragment.glsl'
import hologramVertexShader from './shaders/hologram-vertex.glsl'
import hologramFragmentShader from './shaders/hologram-fragment.glsl'
import titlescreenVertexShader from './shaders/titlescreen-vertex.glsl'
import titlescreenFragmentShader from './shaders/titlescreen-fragment.glsl'

// Common lighting chunks
import lightingVertexChunk from './shaders/common/lighting-vertex.glsl'
import lightingFragmentChunkRaw from './shaders/common/lighting-fragment.glsl'
import shadowFragmentChunk from './shaders/common/shadow-fragment.glsl'

// Nested include (no-op if vite-plugin-glsl already resolved it)
const lightingFragmentChunk = lightingFragmentChunkRaw.replace(
  '#include ./shadow-fragment.glsl',
  shadowFragmentChunk
)

// Shaders that use common lighting (prepend the chunks)
import defaultCharacterVertexShaderRaw from './shaders/default-character-vertex.glsl'
import defaultCharacterFragmentShaderRaw from './shaders/default-character-fragment.glsl'
import landVertexShaderRaw from './shaders/land-vertex.glsl'
import landFragmentShaderRaw from './shaders/land-fragment.glsl'
import sandVertexShaderRaw from './shaders/sand-vertex.glsl'
import sandFragmentShaderRaw from './shaders/sand-fragment.glsl'
import concreteVertexShaderRaw from './shaders/concrete-vertex.glsl'
import concreteFragmentShaderRaw from './shaders/concrete-fragment.glsl'
import woodVertexShaderRaw from './shaders/wood-vertex.glsl'
import woodFragmentShaderRaw from './shaders/wood-fragment.glsl'
import silhouetteVertexShader from './shaders/silhouette-vertex.glsl'
import silhouetteFragmentShader from './shaders/silhouette-fragment.glsl'
import highlightVertexShader from './shaders/highlight-vertex.glsl'
import highlightFragmentShader from './shaders/highlight-fragment.glsl'

// Concatenate common lighting code with shaders that use it
// Ocean: shadow receiving only (it has its own lighting model)
const oceanVertexShader = oceanVertexShaderRaw.replace(
  '#include ./common/lighting-vertex.glsl',
  lightingVertexChunk
)
const oceanFragmentShader = oceanFragmentShaderRaw.replace(
  '#include ./common/shadow-fragment.glsl',
  shadowFragmentChunk
)
const defaultCharacterVertexShader = defaultCharacterVertexShaderRaw.replace(
  '#include ./common/lighting-vertex.glsl',
  lightingVertexChunk
)
const defaultCharacterFragmentShader = defaultCharacterFragmentShaderRaw.replace(
  '#include ./common/lighting-fragment.glsl',
  lightingFragmentChunk
)
const landVertexShader = landVertexShaderRaw.replace(
  '#include ./common/lighting-vertex.glsl',
  lightingVertexChunk
)
const landFragmentShader = landFragmentShaderRaw.replace(
  '#include ./common/lighting-fragment.glsl',
  lightingFragmentChunk
)
const sandVertexShader = sandVertexShaderRaw.replace(
  '#include ./common/lighting-vertex.glsl',
  lightingVertexChunk
)
const sandFragmentShader = sandFragmentShaderRaw.replace(
  '#include ./common/lighting-fragment.glsl',
  lightingFragmentChunk
)
const concreteVertexShader = concreteVertexShaderRaw.replace(
  '#include ./common/lighting-vertex.glsl',
  lightingVertexChunk
)
const concreteFragmentShader = concreteFragmentShaderRaw.replace(
  '#include ./common/lighting-fragment.glsl',
  lightingFragmentChunk
)
const woodVertexShader = woodVertexShaderRaw.replace(
  '#include ./common/lighting-vertex.glsl',
  lightingVertexChunk
)
const woodFragmentShader = woodFragmentShaderRaw.replace(
  '#include ./common/lighting-fragment.glsl',
  lightingFragmentChunk
)

// Shader registry for easy access
export const SHADERS = {
  'src/shaders/ocean-vertex.glsl': oceanVertexShader,
  'src/shaders/ocean-fragment.glsl': oceanFragmentShader,
  'src/shaders/land-vertex.glsl': landVertexShader,
  'src/shaders/land-fragment.glsl': landFragmentShader,
  'src/shaders/hologram-vertex.glsl': hologramVertexShader,
  'src/shaders/hologram-fragment.glsl': hologramFragmentShader,
  'src/shaders/titlescreen-vertex.glsl': titlescreenVertexShader,
  'src/shaders/titlescreen-fragment.glsl': titlescreenFragmentShader,
  'src/shaders/default-character-vertex.glsl': defaultCharacterVertexShader,
  'src/shaders/default-character-fragment.glsl': defaultCharacterFragmentShader,
  'src/shaders/sand-vertex.glsl': sandVertexShader,
  'src/shaders/sand-fragment.glsl': sandFragmentShader,
  'src/shaders/concrete-vertex.glsl': concreteVertexShader,
  'src/shaders/concrete-fragment.glsl': concreteFragmentShader,
  'src/shaders/wood-vertex.glsl': woodVertexShader,
  'src/shaders/wood-fragment.glsl': woodFragmentShader,
  'src/shaders/silhouette-vertex.glsl': silhouetteVertexShader,
  'src/shaders/silhouette-fragment.glsl': silhouetteFragmentShader,
  'src/shaders/highlight-vertex.glsl': highlightVertexShader,
  'src/shaders/highlight-fragment.glsl': highlightFragmentShader,
} as const

export type ShaderPath = keyof typeof SHADERS

/** Pre-processed common lighting chunks (includes already resolved by Vite). */
export const LIGHTING_VERTEX_CHUNK   = lightingVertexChunk
export const LIGHTING_FRAGMENT_CHUNK = lightingFragmentChunk
