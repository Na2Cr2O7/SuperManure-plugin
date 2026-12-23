cmake_minimum_required(VERSION 3.22)
project(supermanure-jni LANGUAGES C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_VISIBILITY_PRESET default)

add_subdirectory(quickjs)

add_library(supermanure-jni SHARED quickjs_jni.c)
target_include_directories(supermanure-jni PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/quickjs)
target_link_libraries(supermanure-jni qjs)
