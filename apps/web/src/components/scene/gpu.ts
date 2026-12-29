const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

/**
 * Видеокарты нет, картинку считает процессор: первый кадр занимает секунды и держит страницу.
 * `failIfMajorPerformanceCaveat` для этого не годится: Chromium со SwiftShader его не учитывает.
 */
export function drawsInSoftware(gl: Pick<WebGLRenderingContext, "getExtension" | "getParameter">) {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return SOFTWARE.test(String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : ""));
}
