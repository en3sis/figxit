#include "hyprland.h"

#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>

namespace Hyprland
{

QString socketPath(const QString &name)
{
    const QString signature = qEnvironmentVariable("HYPRLAND_INSTANCE_SIGNATURE");
    if (signature.isEmpty() || signature.contains(QLatin1Char('/'))) return {};
    const QString runtime = qEnvironmentVariable("XDG_RUNTIME_DIR");
    const QString current = runtime + QStringLiteral("/hypr/") + signature + QLatin1Char('/') + name;
    if (!runtime.isEmpty() && QFileInfo::exists(current)) return current;
    const QString legacy = QStringLiteral("/tmp/hypr/") + signature + QLatin1Char('/') + name;
    return QFileInfo::exists(legacy) ? legacy : QString();
}

std::optional<WindowInfo> windowFrom(const QByteArray &activeWindow, const QByteArray &monitors)
{
    const QJsonObject window = QJsonDocument::fromJson(activeWindow).object();
    const QJsonArray at = window.value(QLatin1String("at")).toArray();
    const QJsonArray size = window.value(QLatin1String("size")).toArray();
    const QString address = window.value(QLatin1String("address")).toString();
    if (address.isEmpty() || at.size() != 2 || size.size() != 2) return std::nullopt;
    if (window.value(QLatin1String("hidden")).toBool() || !window.value(QLatin1String("mapped")).toBool(true)) return std::nullopt;

    WindowInfo info;
    info.id = address;
    info.pid = window.value(QLatin1String("pid")).toInteger();
    info.appId = window.value(QLatin1String("class")).toString();
    info.client = QRect(at.at(0).toInt(), at.at(1).toInt(), size.at(0).toInt(), size.at(1).toInt());
    const qint64 monitor = window.value(QLatin1String("monitor")).toInteger(-1);
    for (const QJsonValue &value : QJsonDocument::fromJson(monitors).array()) {
        const QJsonObject output = value.toObject();
        if (output.value(QLatin1String("id")).toInteger(-2) != monitor) continue;
        info.output = output.value(QLatin1String("name")).toString();
        info.scale = output.value(QLatin1String("scale")).toDouble();
        break;
    }
    return info;
}

bool movesWindows(const QByteArray &event)
{
    const qsizetype end = event.indexOf(">>");
    const QByteArray name = end < 0 ? event : event.left(end);
    static const QByteArrayList quiet{"windowtitle", "windowtitlev2", "activelayout", "submap", "urgent", "bell", "screencast", "screencastv2", "openlayer",
                                      "closelayer", "ignoregrouplock", "lockgroups"};
    return !name.isEmpty() && !quiet.contains(name);
}

}
