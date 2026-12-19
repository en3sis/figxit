#pragma once

#include "locator.h"

#include <QByteArray>
#include <QString>
#include <optional>

namespace Hyprland
{

QString socketPath(const QString &name);

std::optional<WindowInfo> windowFrom(const QByteArray &activeWindow, const QByteArray &monitors);

bool movesWindows(const QByteArray &event);

}
