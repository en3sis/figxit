#pragma once

#include "preferences.h"

#include <QPalette>
#include <QString>
#include <optional>

QPalette breezePalette(bool dark);
QPalette adwaitaPalette(bool dark, const QColor &accent = {});
QColor highlightInk(const QPalette &palette);
QPalette paletteFromKdeGlobals(const QString &text);
std::optional<QPalette> paletteFromOmarchyColors(const QString &text);

QPalette desktopPalette();
QPalette popupPalette(Theme theme);
