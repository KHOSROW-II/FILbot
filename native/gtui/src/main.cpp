#include <SDL3/SDL.h>
#define GL_GLEXT_PROTOTYPES 1
#include <SDL3/SDL_opengl.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kEyeHeight = 1.62f;
constexpr float kPlayerRadius = 0.30f;
constexpr float kPlayerHeight = 1.80f;
constexpr float kMouseSensitivity = 0.0024f;

struct Vec3 {
    float x{};
    float y{};
    float z{};

    Vec3 operator+(const Vec3& other) const { return {x + other.x, y + other.y, z + other.z}; }
    Vec3 operator-(const Vec3& other) const { return {x - other.x, y - other.y, z - other.z}; }
    Vec3 operator*(float scalar) const { return {x * scalar, y * scalar, z * scalar}; }
};

float dot(const Vec3& a, const Vec3& b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

Vec3 cross(const Vec3& a, const Vec3& b) {
    return {
        a.y * b.z - a.z * b.y,
        a.z * b.x - a.x * b.z,
        a.x * b.y - a.y * b.x
    };
}

Vec3 normalized(const Vec3& value) {
    const float length = std::sqrt(dot(value, value));
    if (length <= 0.000001f) return {};
    return value * (1.0f / length);
}

float radians(float degrees) {
    return degrees * (kPi / 180.0f);
}

struct Mat4 {
    std::array<float, 16> value{};
};

Mat4 perspective(float fovDegrees, float aspect, float nearPlane, float farPlane) {
    const float tangent = std::tan(radians(fovDegrees) * 0.5f);
    Mat4 result{};
    result.value[0] = 1.0f / (aspect * tangent);
    result.value[5] = 1.0f / tangent;
    result.value[10] = (farPlane + nearPlane) / (nearPlane - farPlane);
    result.value[11] = -1.0f;
    result.value[14] = (2.0f * farPlane * nearPlane) / (nearPlane - farPlane);
    return result;
}

Mat4 lookAt(const Vec3& eye, const Vec3& center, const Vec3& up) {
    const Vec3 forward = normalized(center - eye);
    const Vec3 side = normalized(cross(forward, up));
    const Vec3 correctedUp = cross(side, forward);

    Mat4 result{};
    result.value[0] = side.x;
    result.value[4] = side.y;
    result.value[8] = side.z;
    result.value[1] = correctedUp.x;
    result.value[5] = correctedUp.y;
    result.value[9] = correctedUp.z;
    result.value[2] = -forward.x;
    result.value[6] = -forward.y;
    result.value[10] = -forward.z;
    result.value[12] = -dot(side, eye);
    result.value[13] = -dot(correctedUp, eye);
    result.value[14] = dot(forward, eye);
    result.value[15] = 1.0f;
    return result;
}

struct Coord {
    int x{};
    int y{};
    int z{};
    bool operator==(const Coord&) const = default;
};

struct CoordHash {
    std::size_t operator()(const Coord& value) const noexcept {
        const auto hx = std::hash<int>{}(value.x);
        const auto hy = std::hash<int>{}(value.y);
        const auto hz = std::hash<int>{}(value.z);
        return hx ^ (hy + 0x9e3779b9U + (hx << 6U) + (hx >> 2U)) ^
               (hz + 0x9e3779b9U + (hy << 6U) + (hy >> 2U));
    }
};

using Color = std::array<float, 3>;

struct Vertex {
    float position[3];
    float normal[3];
    float color[3];
};

struct Face {
    Vec3 normal;
    std::array<Vec3, 4> corners;
    Coord neighbor;
};

const std::array<Face, 6> kFaces{{
    {{ 1, 0, 0}, {{{1,0,0},{1,1,0},{1,1,1},{1,0,1}}}, { 1, 0, 0}},
    {{-1, 0, 0}, {{{0,0,1},{0,1,1},{0,1,0},{0,0,0}}}, {-1, 0, 0}},
    {{ 0, 1, 0}, {{{0,1,0},{0,1,1},{1,1,1},{1,1,0}}}, { 0, 1, 0}},
    {{ 0,-1, 0}, {{{0,0,1},{0,0,0},{1,0,0},{1,0,1}}}, { 0,-1, 0}},
    {{ 0, 0, 1}, {{{1,0,1},{1,1,1},{0,1,1},{0,0,1}}}, { 0, 0, 1}},
    {{ 0, 0,-1}, {{{0,0,0},{0,1,0},{1,1,0},{1,0,0}}}, { 0, 0,-1}}
}};

class VoxelScene {
public:
    void setBlock(int x, int y, int z, Color color) {
        blocks_[Coord{x, y, z}] = color;
    }

    bool hasBlock(int x, int y, int z) const {
        return blocks_.contains(Coord{x, y, z});
    }

    bool collides(const Vec3& eyePosition) const {
        const float feet = eyePosition.y - kEyeHeight;
        const int minX = static_cast<int>(std::floor(eyePosition.x - kPlayerRadius));
        const int maxX = static_cast<int>(std::floor(eyePosition.x + kPlayerRadius));
        const int minY = static_cast<int>(std::floor(feet + 0.0001f));
        const int maxY = static_cast<int>(std::floor(feet + kPlayerHeight - 0.0001f));
        const int minZ = static_cast<int>(std::floor(eyePosition.z - kPlayerRadius));
        const int maxZ = static_cast<int>(std::floor(eyePosition.z + kPlayerRadius));

        for (int x = minX; x <= maxX; ++x) {
            for (int y = minY; y <= maxY; ++y) {
                for (int z = minZ; z <= maxZ; ++z) {
                    if (hasBlock(x, y, z)) return true;
                }
            }
        }
        return false;
    }

    std::vector<Vertex> buildVisibleFaces() const {
        std::vector<Vertex> vertices;
        vertices.reserve(blocks_.size() * 18U);

        constexpr std::array<int, 6> indices{0, 1, 2, 0, 2, 3};
        for (const auto& [position, color] : blocks_) {
            for (const Face& face : kFaces) {
                const Coord adjacent{
                    position.x + face.neighbor.x,
                    position.y + face.neighbor.y,
                    position.z + face.neighbor.z
                };
                if (blocks_.contains(adjacent)) continue;

                for (const int index : indices) {
                    const Vec3& corner = face.corners[static_cast<std::size_t>(index)];
                    Vertex vertex{};
                    vertex.position[0] = static_cast<float>(position.x) + corner.x;
                    vertex.position[1] = static_cast<float>(position.y) + corner.y;
                    vertex.position[2] = static_cast<float>(position.z) + corner.z;
                    vertex.normal[0] = face.normal.x;
                    vertex.normal[1] = face.normal.y;
                    vertex.normal[2] = face.normal.z;
                    vertex.color[0] = color[0];
                    vertex.color[1] = color[1];
                    vertex.color[2] = color[2];
                    vertices.push_back(vertex);
                }
            }
        }
        return vertices;
    }

    std::size_t blockCount() const { return blocks_.size(); }

private:
    std::unordered_map<Coord, Color, CoordHash> blocks_;
};

void addTree(VoxelScene& scene, int x, int z) {
    const Color wood{0.38f, 0.23f, 0.12f};
    const Color leaves{0.16f, 0.43f, 0.20f};
    for (int y = 1; y <= 4; ++y) scene.setBlock(x, y, z, wood);

    for (int y = 3; y <= 6; ++y) {
        const int radius = y == 6 ? 1 : 2;
        for (int dx = -radius; dx <= radius; ++dx) {
            for (int dz = -radius; dz <= radius; ++dz) {
                if (std::abs(dx) + std::abs(dz) > radius + 1) continue;
                scene.setBlock(x + dx, y, z + dz, leaves);
            }
        }
    }
    for (int y = 1; y <= 4; ++y) scene.setBlock(x, y, z, wood);
}

VoxelScene makeDemoScene() {
    VoxelScene scene;
    const Color grassA{0.28f, 0.50f, 0.22f};
    const Color grassB{0.25f, 0.46f, 0.20f};
    const Color stone{0.43f, 0.45f, 0.47f};
    const Color cobble{0.34f, 0.36f, 0.38f};
    const Color brick{0.47f, 0.25f, 0.20f};
    const Color sand{0.67f, 0.59f, 0.37f};

    for (int x = -18; x <= 18; ++x) {
        for (int z = -18; z <= 18; ++z) {
            const bool alternate = ((x + z) & 1) == 0;
            scene.setBlock(x, 0, z, alternate ? grassA : grassB);
        }
    }

    for (int z = -12; z <= 2; ++z) {
        scene.setBlock(-2, 0, z, cobble);
        scene.setBlock(-1, 0, z, cobble);
        scene.setBlock(0, 0, z, cobble);
        scene.setBlock(1, 0, z, cobble);
        scene.setBlock(2, 0, z, cobble);
    }

    for (int x = -7; x <= 7; ++x) {
        for (int y = 1; y <= 5; ++y) {
            if (std::abs(x) <= 1 && y <= 3) continue;
            scene.setBlock(x, y, -13, (y == 1 || x % 2 == 0) ? brick : stone);
        }
    }
    for (const int x : {-7, -6, 6, 7}) {
        for (int y = 1; y <= 7; ++y) scene.setBlock(x, y, -13, stone);
    }

    for (const int x : {-10, 10}) {
        for (const int z : {-8, 0}) {
            for (int y = 1; y <= 5; ++y) scene.setBlock(x, y, z, stone);
            for (int dx = -1; dx <= 1; ++dx) {
                for (int dz = -1; dz <= 1; ++dz) {
                    scene.setBlock(x + dx, 1, z + dz, cobble);
                }
            }
        }
    }

    for (int x = -9; x <= 9; ++x) {
        if (std::abs(x) < 3) continue;
        scene.setBlock(x, 1, -3, sand);
    }

    addTree(scene, -6, -2);
    addTree(scene, 6, -2);
    addTree(scene, -12, 6);
    addTree(scene, 12, 7);
    addTree(scene, -4, -10);
    addTree(scene, 4, -10);

    return scene;
}

struct Camera {
    Vec3 position{0.5f, 2.62f, 12.5f};
    float yaw{0.0f};
    float pitch{-0.025f};
    float verticalVelocity{0.0f};

    Vec3 forward() const {
        const float cp = std::cos(pitch);
        return normalized({-std::sin(yaw) * cp, std::sin(pitch), -std::cos(yaw) * cp});
    }
};

struct GLApi {
    PFNGLGENVERTEXARRAYSPROC GenVertexArrays{};
    PFNGLBINDVERTEXARRAYPROC BindVertexArray{};
    PFNGLDELETEVERTEXARRAYSPROC DeleteVertexArrays{};
    PFNGLGENBUFFERSPROC GenBuffers{};
    PFNGLBINDBUFFERPROC BindBuffer{};
    PFNGLBUFFERDATAPROC BufferData{};
    PFNGLDELETEBUFFERSPROC DeleteBuffers{};
    PFNGLENABLEVERTEXATTRIBARRAYPROC EnableVertexAttribArray{};
    PFNGLVERTEXATTRIBPOINTERPROC VertexAttribPointer{};
    PFNGLCREATESHADERPROC CreateShader{};
    PFNGLSHADERSOURCEPROC ShaderSource{};
    PFNGLCOMPILESHADERPROC CompileShader{};
    PFNGLGETSHADERIVPROC GetShaderiv{};
    PFNGLGETSHADERINFOLOGPROC GetShaderInfoLog{};
    PFNGLDELETESHADERPROC DeleteShader{};
    PFNGLCREATEPROGRAMPROC CreateProgram{};
    PFNGLATTACHSHADERPROC AttachShader{};
    PFNGLLINKPROGRAMPROC LinkProgram{};
    PFNGLGETPROGRAMIVPROC GetProgramiv{};
    PFNGLGETPROGRAMINFOLOGPROC GetProgramInfoLog{};
    PFNGLDELETEPROGRAMPROC DeleteProgram{};
    PFNGLUSEPROGRAMPROC UseProgram{};
    PFNGLGETUNIFORMLOCATIONPROC GetUniformLocation{};
    PFNGLUNIFORMMATRIX4FVPROC UniformMatrix4fv{};
    PFNGLDRAWARRAYSPROC DrawArrays{};

    template <typename T>
    static T load(const char* name) {
        const SDL_FunctionPointer address = SDL_GL_GetProcAddress(name);
        if (!address) throw std::runtime_error(std::string("OpenGL entry point missing: ") + name);
        return reinterpret_cast<T>(address);
    }

    void initialize() {
        GenVertexArrays = load<PFNGLGENVERTEXARRAYSPROC>("glGenVertexArrays");
        BindVertexArray = load<PFNGLBINDVERTEXARRAYPROC>("glBindVertexArray");
        DeleteVertexArrays = load<PFNGLDELETEVERTEXARRAYSPROC>("glDeleteVertexArrays");
        GenBuffers = load<PFNGLGENBUFFERSPROC>("glGenBuffers");
        BindBuffer = load<PFNGLBINDBUFFERPROC>("glBindBuffer");
        BufferData = load<PFNGLBUFFERDATAPROC>("glBufferData");
        DeleteBuffers = load<PFNGLDELETEBUFFERSPROC>("glDeleteBuffers");
        EnableVertexAttribArray = load<PFNGLENABLEVERTEXATTRIBARRAYPROC>("glEnableVertexAttribArray");
        VertexAttribPointer = load<PFNGLVERTEXATTRIBPOINTERPROC>("glVertexAttribPointer");
        CreateShader = load<PFNGLCREATESHADERPROC>("glCreateShader");
        ShaderSource = load<PFNGLSHADERSOURCEPROC>("glShaderSource");
        CompileShader = load<PFNGLCOMPILESHADERPROC>("glCompileShader");
        GetShaderiv = load<PFNGLGETSHADERIVPROC>("glGetShaderiv");
        GetShaderInfoLog = load<PFNGLGETSHADERINFOLOGPROC>("glGetShaderInfoLog");
        DeleteShader = load<PFNGLDELETESHADERPROC>("glDeleteShader");
        CreateProgram = load<PFNGLCREATEPROGRAMPROC>("glCreateProgram");
        AttachShader = load<PFNGLATTACHSHADERPROC>("glAttachShader");
        LinkProgram = load<PFNGLLINKPROGRAMPROC>("glLinkProgram");
        GetProgramiv = load<PFNGLGETPROGRAMIVPROC>("glGetProgramiv");
        GetProgramInfoLog = load<PFNGLGETPROGRAMINFOLOGPROC>("glGetProgramInfoLog");
        DeleteProgram = load<PFNGLDELETEPROGRAMPROC>("glDeleteProgram");
        UseProgram = load<PFNGLUSEPROGRAMPROC>("glUseProgram");
        GetUniformLocation = load<PFNGLGETUNIFORMLOCATIONPROC>("glGetUniformLocation");
        UniformMatrix4fv = load<PFNGLUNIFORMMATRIX4FVPROC>("glUniformMatrix4fv");
        DrawArrays = load<PFNGLDRAWARRAYSPROC>("glDrawArrays");
    }
};

GLuint compileShader(GLApi& gl, GLenum type, const char* source) {
    const GLuint shader = gl.CreateShader(type);
    const GLchar* sourcePointer = source;
    gl.ShaderSource(shader, 1, &sourcePointer, nullptr);
    gl.CompileShader(shader);

    GLint compiled = GL_FALSE;
    gl.GetShaderiv(shader, GL_COMPILE_STATUS, &compiled);
    if (compiled == GL_TRUE) return shader;

    std::array<GLchar, 2048> log{};
    GLsizei length = 0;
    gl.GetShaderInfoLog(shader, static_cast<GLsizei>(log.size()), &length, log.data());
    gl.DeleteShader(shader);
    throw std::runtime_error("Shader compilation failed: " + std::string(log.data(), static_cast<std::size_t>(length)));
}

GLuint createProgram(GLApi& gl) {
    constexpr const char* vertexSource = R"GLSL(#version 330 core
layout (location = 0) in vec3 aPosition;
layout (location = 1) in vec3 aNormal;
layout (location = 2) in vec3 aColor;

uniform mat4 uView;
uniform mat4 uProjection;

out vec3 vNormal;
out vec3 vColor;
out float vDistance;

void main() {
    vec4 viewPosition = uView * vec4(aPosition, 1.0);
    gl_Position = uProjection * viewPosition;
    vNormal = aNormal;
    vColor = aColor;
    vDistance = length(viewPosition.xyz);
}
)GLSL";

    constexpr const char* fragmentSource = R"GLSL(#version 330 core
in vec3 vNormal;
in vec3 vColor;
in float vDistance;

out vec4 FragColor;

void main() {
    vec3 lightDirection = normalize(vec3(-0.45, 0.82, -0.35));
    float diffuse = max(dot(normalize(vNormal), lightDirection), 0.0);
    float ambient = vNormal.y > 0.5 ? 0.42 : 0.28;
    vec3 litColor = vColor * (ambient + diffuse * 0.72);
    float fog = smoothstep(28.0, 62.0, vDistance);
    vec3 skyColor = vec3(0.48, 0.63, 0.76);
    FragColor = vec4(mix(litColor, skyColor, fog), 1.0);
}
)GLSL";

    const GLuint vertexShader = compileShader(gl, GL_VERTEX_SHADER, vertexSource);
    GLuint fragmentShader = 0;
    GLuint program = 0;
    try {
        fragmentShader = compileShader(gl, GL_FRAGMENT_SHADER, fragmentSource);
        program = gl.CreateProgram();
        gl.AttachShader(program, vertexShader);
        gl.AttachShader(program, fragmentShader);
        gl.LinkProgram(program);

        GLint linked = GL_FALSE;
        gl.GetProgramiv(program, GL_LINK_STATUS, &linked);
        if (linked != GL_TRUE) {
            std::array<GLchar, 2048> log{};
            GLsizei length = 0;
            gl.GetProgramInfoLog(program, static_cast<GLsizei>(log.size()), &length, log.data());
            throw std::runtime_error("Shader link failed: " + std::string(log.data(), static_cast<std::size_t>(length)));
        }
    } catch (...) {
        if (program != 0) gl.DeleteProgram(program);
        if (fragmentShader != 0) gl.DeleteShader(fragmentShader);
        gl.DeleteShader(vertexShader);
        throw;
    }

    gl.DeleteShader(vertexShader);
    gl.DeleteShader(fragmentShader);
    return program;
}

void updatePlayer(Camera& camera, const VoxelScene& scene, const bool* keys,
                  bool jumpRequested, float deltaSeconds) {
    const bool forwardKey = keys[SDL_SCANCODE_W] || keys[SDL_SCANCODE_UP];
    const bool backKey = keys[SDL_SCANCODE_S] || keys[SDL_SCANCODE_DOWN];
    const bool leftKey = keys[SDL_SCANCODE_A] || keys[SDL_SCANCODE_LEFT];
    const bool rightKey = keys[SDL_SCANCODE_D] || keys[SDL_SCANCODE_RIGHT];

    const float forwardAmount = (forwardKey ? 1.0f : 0.0f) - (backKey ? 1.0f : 0.0f);
    const float strafeAmount = (rightKey ? 1.0f : 0.0f) - (leftKey ? 1.0f : 0.0f);
    const float moveLength = std::sqrt(forwardAmount * forwardAmount + strafeAmount * strafeAmount);
    if (moveLength > 0.0f) {
        const float speed = keys[SDL_SCANCODE_LCTRL] ? 1.45f :
                            (keys[SDL_SCANCODE_LSHIFT] ? 7.2f : 4.4f);
        const float yaw = camera.yaw;
        const Vec3 forward{-std::sin(yaw), 0.0f, -std::cos(yaw)};
        const Vec3 right{std::cos(yaw), 0.0f, -std::sin(yaw)};
        const Vec3 movement = (forward * forwardAmount + right * strafeAmount) *
                              (speed * deltaSeconds / moveLength);

        Vec3 candidate = camera.position;
        candidate.x += movement.x;
        if (!scene.collides(candidate)) camera.position.x = candidate.x;

        candidate = camera.position;
        candidate.z += movement.z;
        if (!scene.collides(candidate)) camera.position.z = candidate.z;
    }

    const Vec3 groundProbe = camera.position + Vec3{0.0f, -0.055f, 0.0f};
    const bool grounded = scene.collides(groundProbe);
    if (jumpRequested && grounded) camera.verticalVelocity = 7.2f;

    camera.verticalVelocity -= 19.0f * deltaSeconds;
    Vec3 candidate = camera.position;
    candidate.y += camera.verticalVelocity * deltaSeconds;

    if (!scene.collides(candidate)) {
        camera.position.y = candidate.y;
    } else {
        if (camera.verticalVelocity < 0.0f) {
            float freeY = camera.position.y;
            float blockedY = candidate.y;
            for (int iteration = 0; iteration < 10; ++iteration) {
                const float middleY = (freeY + blockedY) * 0.5f;
                Vec3 probe = camera.position;
                probe.y = middleY;
                if (scene.collides(probe)) blockedY = middleY;
                else freeY = middleY;
            }
            camera.position.y = freeY;
        }
        camera.verticalVelocity = 0.0f;
    }
}

void printHelp() {
    std::cout
        << "FILbot GTUI OpenGL prototype\n"
        << "Controls: WASD move | mouse look | Space jump | Shift sprint | Ctrl sneak\n"
        << "F11 toggle fullscreen | Esc release mouse (Esc again exits) | left click capture | Q quit\n"
        << "Options: --fullscreen (default), --windowed, --help, --version\n";
}

} // namespace

int main(int argc, char** argv) {
    bool fullscreen = true;
    for (int index = 1; index < argc; ++index) {
        const std::string argument = argv[index];
        if (argument == "--help" || argument == "-h") {
            printHelp();
            return 0;
        }
        if (argument == "--version") {
            std::cout << "FILbot GTUI OpenGL 0.1.0\n";
            return 0;
        }
        if (argument == "--windowed") fullscreen = false;
        if (argument == "--fullscreen") fullscreen = true;
    }

    SDL_Window* window = nullptr;
    SDL_GLContext context = nullptr;
    GLApi gl{};
    GLuint vertexArray = 0;
    GLuint vertexBuffer = 0;
    GLuint program = 0;
    bool glReady = false;

    try {
        if (!SDL_Init(SDL_INIT_VIDEO)) {
            throw std::runtime_error(std::string("SDL initialization failed: ") + SDL_GetError());
        }

        const std::array<std::pair<SDL_GLAttr, int>, 6> attributes{{
            {SDL_GL_CONTEXT_MAJOR_VERSION, 3},
            {SDL_GL_CONTEXT_MINOR_VERSION, 3},
            {SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_CORE},
            {SDL_GL_DOUBLEBUFFER, 1},
            {SDL_GL_DEPTH_SIZE, 24},
            {SDL_GL_ACCELERATED_VISUAL, 1}
        }};
        for (const auto& [attribute, value] : attributes) {
            if (!SDL_GL_SetAttribute(attribute, value)) {
                throw std::runtime_error(std::string("Could not request OpenGL context attributes: ") + SDL_GetError());
            }
        }

        SDL_WindowFlags flags = SDL_WINDOW_OPENGL | SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY;
        if (fullscreen) flags |= SDL_WINDOW_FULLSCREEN;
        window = SDL_CreateWindow("FILbot GTUI | OpenGL", 1280, 720, flags);
        if (!window) {
            throw std::runtime_error(std::string("Window creation failed: ") + SDL_GetError());
        }

        context = SDL_GL_CreateContext(window);
        if (!context) {
            throw std::runtime_error(std::string("OpenGL 3.3 context creation failed: ") + SDL_GetError());
        }
        if (!SDL_GL_MakeCurrent(window, context)) {
            throw std::runtime_error(std::string("Could not activate OpenGL context: ") + SDL_GetError());
        }

        gl.initialize();
        glReady = true;

        const auto* rendererName = reinterpret_cast<const char*>(glGetString(GL_RENDERER));
        const auto* versionName = reinterpret_cast<const char*>(glGetString(GL_VERSION));
        std::cout << "GPU renderer: " << (rendererName ? rendererName : "unknown") << '\n'
                  << "OpenGL: " << (versionName ? versionName : "unknown") << '\n';

        if (!SDL_GL_SetSwapInterval(1)) {
            std::cerr << "VSync unavailable: " << SDL_GetError() << '\n';
        }

        VoxelScene scene = makeDemoScene();
        const std::vector<Vertex> vertices = scene.buildVisibleFaces();
        if (vertices.empty()) throw std::runtime_error("The demo voxel scene produced no visible geometry.");

        program = createProgram(gl);
        const GLint viewLocation = gl.GetUniformLocation(program, "uView");
        const GLint projectionLocation = gl.GetUniformLocation(program, "uProjection");
        if (viewLocation < 0 || projectionLocation < 0) {
            throw std::runtime_error("Required shader uniforms were not found.");
        }

        gl.GenVertexArrays(1, &vertexArray);
        gl.BindVertexArray(vertexArray);
        gl.GenBuffers(1, &vertexBuffer);
        gl.BindBuffer(GL_ARRAY_BUFFER, vertexBuffer);
        gl.BufferData(GL_ARRAY_BUFFER,
                      static_cast<GLsizeiptr>(vertices.size() * sizeof(Vertex)),
                      vertices.data(), GL_STATIC_DRAW);

        constexpr GLsizei stride = static_cast<GLsizei>(sizeof(Vertex));
        gl.EnableVertexAttribArray(0);
        gl.VertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, stride,
                               reinterpret_cast<const void*>(offsetof(Vertex, position)));
        gl.EnableVertexAttribArray(1);
        gl.VertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, stride,
                               reinterpret_cast<const void*>(offsetof(Vertex, normal)));
        gl.EnableVertexAttribArray(2);
        gl.VertexAttribPointer(2, 3, GL_FLOAT, GL_FALSE, stride,
                               reinterpret_cast<const void*>(offsetof(Vertex, color)));
        gl.BindVertexArray(0);

        glEnable(GL_DEPTH_TEST);
        glDepthFunc(GL_LEQUAL);
        glClearColor(0.48f, 0.63f, 0.76f, 1.0f);

        Camera camera;
        std::array<bool, SDL_SCANCODE_COUNT> keys{};
        bool running = true;
        bool mouseCaptured = SDL_SetWindowRelativeMouseMode(window, true);
        if (!mouseCaptured) {
            std::cerr << "Could not capture relative mouse: " << SDL_GetError()
                      << " (left-click the window to retry)\n";
        }

        bool jumpRequested = false;
        Uint64 previousCounter = SDL_GetPerformanceCounter();
        const double counterFrequency = static_cast<double>(SDL_GetPerformanceFrequency());
        double fpsElapsed = 0.0;
        unsigned int fpsFrames = 0;
        unsigned int displayedFps = 0;

        std::cout << "Loaded " << scene.blockCount() << " demo voxels as "
                  << vertices.size() << " GPU vertices in one draw batch.\n";

        while (running) {
            SDL_Event event{};
            while (SDL_PollEvent(&event)) {
                switch (event.type) {
                    case SDL_EVENT_QUIT:
                    case SDL_EVENT_WINDOW_CLOSE_REQUESTED:
                        running = false;
                        break;

                    case SDL_EVENT_KEY_DOWN: {
                        const SDL_Scancode code = event.key.scancode;
                        if (code >= 0 && code < SDL_SCANCODE_COUNT) keys[static_cast<std::size_t>(code)] = true;
                        if (event.key.repeat) break;

                        if (code == SDL_SCANCODE_Q) {
                            running = false;
                        } else if (code == SDL_SCANCODE_ESCAPE) {
                            if (mouseCaptured) {
                                SDL_SetWindowRelativeMouseMode(window, false);
                                mouseCaptured = false;
                            } else {
                                running = false;
                            }
                        } else if (code == SDL_SCANCODE_F11) {
                            fullscreen = !fullscreen;
                            if (!SDL_SetWindowFullscreen(window, fullscreen)) {
                                std::cerr << "Fullscreen toggle failed: " << SDL_GetError() << '\n';
                                fullscreen = !fullscreen;
                            }
                        } else if (code == SDL_SCANCODE_SPACE) {
                            jumpRequested = true;
                        }
                        break;
                    }

                    case SDL_EVENT_KEY_UP: {
                        const SDL_Scancode code = event.key.scancode;
                        if (code >= 0 && code < SDL_SCANCODE_COUNT) keys[static_cast<std::size_t>(code)] = false;
                        break;
                    }

                    case SDL_EVENT_MOUSE_MOTION:
                        if (mouseCaptured) {
                            camera.yaw += event.motion.xrel * kMouseSensitivity;
                            camera.pitch = std::clamp(
                                camera.pitch - event.motion.yrel * kMouseSensitivity,
                                radians(-82.0f), radians(82.0f));
                        }
                        break;

                    case SDL_EVENT_MOUSE_BUTTON_DOWN:
                        if (!mouseCaptured && event.button.button == SDL_BUTTON_LEFT) {
                            mouseCaptured = SDL_SetWindowRelativeMouseMode(window, true);
                            if (!mouseCaptured) {
                                std::cerr << "Mouse capture failed: " << SDL_GetError() << '\n';
                            }
                        }
                        break;

                    case SDL_EVENT_WINDOW_FOCUS_LOST:
                        keys.fill(false);
                        if (mouseCaptured) {
                            SDL_SetWindowRelativeMouseMode(window, false);
                            mouseCaptured = false;
                        }
                        break;

                    case SDL_EVENT_WINDOW_FOCUS_GAINED:
                        if (!mouseCaptured) {
                            mouseCaptured = SDL_SetWindowRelativeMouseMode(window, true);
                        }
                        break;

                    default:
                        break;
                }
            }

            const Uint64 currentCounter = SDL_GetPerformanceCounter();
            float deltaSeconds = static_cast<float>(
                static_cast<double>(currentCounter - previousCounter) / counterFrequency);
            previousCounter = currentCounter;
            deltaSeconds = std::clamp(deltaSeconds, 0.001f, 0.05f);

            updatePlayer(camera, scene, keys.data(), jumpRequested, deltaSeconds);
            jumpRequested = false;

            int drawableWidth = 1;
            int drawableHeight = 1;
            SDL_GetWindowSizeInPixels(window, &drawableWidth, &drawableHeight);
            drawableWidth = std::max(drawableWidth, 1);
            drawableHeight = std::max(drawableHeight, 1);

            glViewport(0, 0, drawableWidth, drawableHeight);
            glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);

            const Vec3 direction = camera.forward();
            const Mat4 view = lookAt(camera.position, camera.position + direction, {0.0f, 1.0f, 0.0f});
            const Mat4 projection = perspective(
                70.0f,
                static_cast<float>(drawableWidth) / static_cast<float>(drawableHeight),
                0.1f, 100.0f);

            gl.UseProgram(program);
            gl.UniformMatrix4fv(viewLocation, 1, GL_FALSE, view.value.data());
            gl.UniformMatrix4fv(projectionLocation, 1, GL_FALSE, projection.value.data());
            gl.BindVertexArray(vertexArray);
            gl.DrawArrays(GL_TRIANGLES, 0, static_cast<GLsizei>(vertices.size()));
            SDL_GL_SwapWindow(window);

            fpsElapsed += static_cast<double>(deltaSeconds);
            ++fpsFrames;
            if (fpsElapsed >= 1.0) {
                displayedFps = fpsFrames;
                fpsFrames = 0;
                fpsElapsed = 0.0;
                const std::string title = "FILbot GTUI | OpenGL | " +
                    std::to_string(displayedFps) + " FPS | " +
                    (mouseCaptured ? "mouse captured" : "mouse free");
                SDL_SetWindowTitle(window, title.c_str());
            }
        }

        if (mouseCaptured) SDL_SetWindowRelativeMouseMode(window, false);
        gl.BindVertexArray(0);
        if (vertexBuffer != 0) gl.DeleteBuffers(1, &vertexBuffer);
        if (vertexArray != 0) gl.DeleteVertexArrays(1, &vertexArray);
        if (program != 0) gl.DeleteProgram(program);
        SDL_GL_DestroyContext(context);
        context = nullptr;
        SDL_DestroyWindow(window);
        window = nullptr;
        SDL_Quit();
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "[GTUI-GL] " << error.what() << '\n';
        if (glReady) {
            if (vertexBuffer != 0) gl.DeleteBuffers(1, &vertexBuffer);
            if (vertexArray != 0) gl.DeleteVertexArrays(1, &vertexArray);
            if (program != 0) gl.DeleteProgram(program);
        }
        if (context) SDL_GL_DestroyContext(context);
        if (window) SDL_DestroyWindow(window);
        SDL_Quit();
        return 1;
    }
}
