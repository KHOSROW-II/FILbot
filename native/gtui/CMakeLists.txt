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

    # Some distributions expose the SDL3-specific include directory through
    # pkg-config. Our source uses <SDL3/SDL.h>, so ensure the include root
    # (the parent directory containing SDL3/) is also available.
    find_path(GTUI_SDL3_INCLUDE_ROOT
        NAMES SDL3/SDL.h
        HINTS ${SDL3_INCLUDE_DIRS}
        PATH_SUFFIXES ..
    )
    if(NOT GTUI_SDL3_INCLUDE_ROOT)
        message(FATAL_ERROR
            "SDL3 was found through pkg-config, but SDL3/SDL.h was not found. "
            "Install the SDL3 development headers (for example: libsdl3-dev)."
        )
    endif()
    message(STATUS "GTUI SDL3 header root: ${GTUI_SDL3_INCLUDE_ROOT}")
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

if(GTUI_SDL3_INCLUDE_ROOT)
    target_include_directories(gtui-gl PRIVATE "${GTUI_SDL3_INCLUDE_ROOT}")
endif()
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
