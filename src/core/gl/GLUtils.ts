// src/core/gl/GLUtils.ts
//
// Utilidades mínimas de WebGL2: programas, texturas y framebuffers.

export class ShaderProgram {
    public readonly program: WebGLProgram;
    private uniforms = new Map<string, WebGLUniformLocation | null>();
    private gl: WebGL2RenderingContext;

    constructor(gl: WebGL2RenderingContext, vsSource: string, fsSource: string, label = 'program') {
        this.gl = gl;
        const vs = compile(gl, gl.VERTEX_SHADER, vsSource, label);
        const fs = compile(gl, gl.FRAGMENT_SHADER, fsSource, label);
        const program = gl.createProgram()!;
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            const log = gl.getProgramInfoLog(program);
            throw new Error(`[GL] Link error (${label}): ${log}`);
        }
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        this.program = program;
    }

    public use(): void {
        this.gl.useProgram(this.program);
    }

    public loc(name: string): WebGLUniformLocation | null {
        let l = this.uniforms.get(name);
        if (l === undefined) {
            l = this.gl.getUniformLocation(this.program, name);
            this.uniforms.set(name, l);
        }
        return l;
    }
}

function compile(gl: WebGL2RenderingContext, type: number, source: string, label: string): WebGLShader {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`[GL] Compile error (${label}, ${type === gl.VERTEX_SHADER ? 'VS' : 'FS'}): ${log}`);
    }
    return shader;
}

/**
 * Framebuffer con textura RGBA8 premultiplicada (+ stencil opcional).
 */
export class RenderTexture {
    public fbo: WebGLFramebuffer;
    public texture: WebGLTexture;
    public width = 0;
    public height = 0;
    private gl: WebGL2RenderingContext;
    private stencil: WebGLRenderbuffer | null = null;
    private withStencil: boolean;

    constructor(gl: WebGL2RenderingContext, width: number, height: number, withStencil = false) {
        this.gl = gl;
        this.withStencil = withStencil;
        this.fbo = gl.createFramebuffer()!;
        this.texture = gl.createTexture()!;
        this.resize(width, height);
    }

    public resize(width: number, height: number): void {
        width = Math.max(1, Math.floor(width));
        height = Math.max(1, Math.floor(height));
        if (width === this.width && height === this.height) return;
        const gl = this.gl;
        this.width = width;
        this.height = height;

        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);

        if (this.withStencil) {
            if (!this.stencil) this.stencil = gl.createRenderbuffer()!;
            gl.bindRenderbuffer(gl.RENDERBUFFER, this.stencil);
            gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, width, height);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this.stencil);
        }

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    public bind(): void {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, this.width, this.height);
    }

    public clear(): void {
        const gl = this.gl;
        this.bind();
        gl.disable(gl.SCISSOR_TEST);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | (this.withStencil ? gl.STENCIL_BUFFER_BIT : 0));
    }

    public dispose(): void {
        const gl = this.gl;
        gl.deleteFramebuffer(this.fbo);
        gl.deleteTexture(this.texture);
        if (this.stencil) gl.deleteRenderbuffer(this.stencil);
    }
}

/**
 * Framebuffer multisample (MSAA) con stencil — usado para rellenos poligonales
 * (FillRenderer) con antialiasing. Se resuelve vía blitFramebuffer a un RenderTexture.
 */
export class MultisampleTarget {
    public fbo: WebGLFramebuffer;
    public width = 0;
    public height = 0;
    private color: WebGLRenderbuffer;
    private depthStencil: WebGLRenderbuffer;
    private gl: WebGL2RenderingContext;
    private samples: number;

    constructor(gl: WebGL2RenderingContext, width: number, height: number) {
        this.gl = gl;
        this.samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
        this.fbo = gl.createFramebuffer()!;
        this.color = gl.createRenderbuffer()!;
        this.depthStencil = gl.createRenderbuffer()!;
        this.resize(width, height);
    }

    public resize(width: number, height: number): void {
        width = Math.max(1, Math.floor(width));
        height = Math.max(1, Math.floor(height));
        if (width === this.width && height === this.height) return;
        const gl = this.gl;
        this.width = width;
        this.height = height;
        gl.bindRenderbuffer(gl.RENDERBUFFER, this.color);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.RGBA8, width, height);
        gl.bindRenderbuffer(gl.RENDERBUFFER, this.depthStencil);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH24_STENCIL8, width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.color);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this.depthStencil);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    public bind(): void {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.viewport(0, 0, this.width, this.height);
    }

    /** Resuelve el MSAA sobre `dest` (mismo tamaño) dentro del rectángulo dado. */
    public resolveTo(dest: RenderTexture, x0: number, y0: number, x1: number, y1: number): void {
        const gl = this.gl;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dest.fbo);
        gl.blitFramebuffer(x0, y0, x1, y1, x0, y0, x1, y1, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    }

    public dispose(): void {
        const gl = this.gl;
        gl.deleteFramebuffer(this.fbo);
        gl.deleteRenderbuffer(this.color);
        gl.deleteRenderbuffer(this.depthStencil);
    }
}

/** Sube un canvas/imagen como textura premultiplicada con mipmaps. */
export function createTextureFromSource(
    gl: WebGL2RenderingContext,
    source: TexImageSource,
    mipmaps = true,
): WebGLTexture {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (mipmaps) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    return tex;
}

export function parseHexColor(hex: string): [number, number, number] {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})/i.exec(hex || '');
    if (!m) return [0, 0, 0];
    return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255];
}
