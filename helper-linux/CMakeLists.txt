cmake_minimum_required(VERSION 3.22)
project(figxit-helper-linux LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE RelWithDebInfo)
endif()

find_package(Qt6 6.5 REQUIRED COMPONENTS Gui Widgets Network DBus Svg)
find_package(Qt6 6.5 OPTIONAL_COMPONENTS Test)
find_package(LayerShellQt 6.6 REQUIRED)

set(placement_core ../helper/Sources/PlacementCore)
add_library(figxit-core STATIC
  ${placement_core}/PlacementCore.c
  src/helper.cpp
  src/hyprland.cpp
  src/icons.cpp
  src/owners.cpp
  src/popup.cpp
  src/placement.cpp
  src/preferences.cpp
  src/protocol.cpp
  src/terminals.cpp
  src/theme.cpp
  src/focus.h
  src/locator.h
)
target_include_directories(figxit-core PRIVATE ${placement_core}/include)
target_compile_options(figxit-core PRIVATE -Wall -Wextra)
target_link_libraries(figxit-core PUBLIC Qt6::Gui Qt6::DBus Qt6::Svg)

add_executable(figxit-helper
  src/main.cpp
  src/server.cpp
  src/backends.cpp
  src/accessibility.cpp
  src/locator/gnome.cpp
  src/locator/hyprland.cpp
  src/locator/kwin.cpp
  src/surface/gnome.cpp
  src/surface/layershell.cpp
  src/resources.qrc
)
set_target_properties(figxit-helper PROPERTIES AUTORCC ON)
target_compile_options(figxit-helper PRIVATE -Wall -Wextra)
target_link_libraries(figxit-helper PRIVATE figxit-core Qt6::Widgets Qt6::Network Qt6::DBus LayerShellQt::Interface)

if(TARGET Qt6::Test)
  enable_testing()
  add_executable(placement_test tests/placement_test.cpp)
  target_link_libraries(placement_test PRIVATE figxit-core Qt6::Test)
  add_test(NAME placement COMMAND placement_test)
  add_executable(helper_test tests/helper_test.cpp)
  target_link_libraries(helper_test PRIVATE figxit-core Qt6::Test)
  add_test(NAME helper COMMAND helper_test)
  add_executable(icons_test tests/icons_test.cpp)
  target_link_libraries(icons_test PRIVATE figxit-core Qt6::Test)
  target_compile_definitions(icons_test PRIVATE FIGXIT_ROOT="${CMAKE_CURRENT_SOURCE_DIR}/..")
  add_test(NAME icons COMMAND icons_test)
  add_executable(preferences_test tests/preferences_test.cpp)
  target_link_libraries(preferences_test PRIVATE figxit-core Qt6::Test)
  add_test(NAME preferences COMMAND preferences_test)
  add_executable(hyprland_test tests/hyprland_test.cpp src/locator/hyprland.cpp)
  target_link_libraries(hyprland_test PRIVATE figxit-core Qt6::Network Qt6::Test)
  add_test(NAME hyprland COMMAND hyprland_test)
endif()
