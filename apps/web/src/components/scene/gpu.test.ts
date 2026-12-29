import { expect, it } from "vitest";

import { drawsInSoftware } from "./gpu";

function gl(name: string | null) {
  return {
    getExtension: () => (name === null ? null : { UNMASKED_RENDERER_WEBGL: 1 }),
    getParameter: () => name,
  } as unknown as WebGLRenderingContext;
}

it.each([
  ["ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)))", true],
  ["llvmpipe (LLVM 15.0.7, 256 bits)", true],
  ["ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)", true],
  ["ANGLE (Apple, ANGLE Metal Renderer: Apple M2)", false],
  ["Adreno (TM) 610", false],
  [null, false],
])("%s — без видеокарты: %s", (name, software) => {
  expect(drawsInSoftware(gl(name))).toBe(software);
});
