cmake_minimum_required(VERSION 3.24)
project(FILbotGTUIGL VERSION 0.1.0 LANGUAGES CXX)

option(GTUI_FORCE_PKGCONFIG "Resolve SDL3 and OpenGL through pkg-config instead of CMake packages" OFF)

if(NOT GTUI_FORCE_PKGCONFIG)
    find_package(SDL3 3.2 QUIET CONFIG)
endif()

if(TARGET SDL3::SDL3)
    set(GTUI_SDL_TARGET SDL3::SDL3)
    message(STATUS "GTUI SDL3 dependency: CMake package")
else()
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(SDL3 REQUIRED IMPORTED_TARGET sdl3>=3.2)
    set(GTUI_SDL_TARGET PkgConfig::SDL3)
    message(STATUS "GTUI SDL3 dependency: pkg-config (${SDL3_VERSION})")
endif()

if(NOT GTUI_FORCE_PKGCONFIG)
    find_package(OpenGL QUIET)
endif()

if(TARGET OpenGL::GL)
    set(GTUI_OPENGL_TARGET OpenGL::GL)
    message(STATUS "GTUI OpenGL dependency: CMake package")
else()
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(GTUI_OPENGL REQUIRED IMPORTED_TARGET gl)
    set(GTUI_OPENGL_TARGET PkgConfig::GTUI_OPENGL)
    message(STATUS "GTUI OpenGL dependency: pkg-config (${GTUI_OPENGL_VERSION})")
endif()

add_executable(gtui-gl
    src/main.cpp
)

target_compile_features(gtui-gl PRIVATE cxx_std_20)
target_link_libraries(gtui-gl PRIVATE ${GTUI_SDL_TARGET} ${GTUI_OPENGL_TARGET})

if(MSVC)
    target_compile_options(gtui-gl PRIVATE /W4 /permissive-)
else()
    target_compile_options(gtui-gl PRIVATE -Wall -Wextra -Wpedantic)
endif()

set_target_properties(gtui-gl PROPERTIES
    CXX_EXTENSIONS OFF
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
)
