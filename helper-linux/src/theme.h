#pragma once

#include "preferences.h"

#include <QPalette>
#include <QString>

QPalette breezePalette(bool dark);
QPalette paletteFromKdeGlobals(const QString &text);

QPalette desktopPalette();
QPalette popupPalette(Theme theme);
