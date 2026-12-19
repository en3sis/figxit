#pragma once

#include "preferences.h"

#include <QPalette>
#include <QString>
#include <optional>

QPalette breezePalette(bool dark);
QPalette paletteFromKdeGlobals(const QString &text);
std::optional<QPalette> paletteFromOmarchyColors(const QString &text);

QPalette desktopPalette();
QPalette popupPalette(Theme theme);
