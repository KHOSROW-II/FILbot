cmake_minimum_required(VERSION 3.24)
project(FILbotGTUIGL VERSION 0.1.0 LANGUAGES CXX)

find_package(SDL3 3.2 REQUIRED CONFIG)
find_package(OpenGL REQUIRED)

add_executable(gtui-gl
    src/main.cpp
)

target_compile_features(gtui-gl PRIVATE cxx_std_20)
target_link_libraries(gtui-gl PRIVATE SDL3::SDL3 OpenGL::GL)

if(MSVC)
    target_compile_options(gtui-gl PRIVATE /W4 /permissive-)
else()
    target_compile_options(gtui-gl PRIVATE -Wall -Wextra -Wpedantic)
endif()

set_target_properties(gtui-gl PROPERTIES
    CXX_EXTENSIONS OFF
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
)
