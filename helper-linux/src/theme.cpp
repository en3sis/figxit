#include "theme.h"

#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusPendingCallWatcher>
#include <QDBusVariant>
#include <QDir>
#include <QFile>
#include <QHash>
#include <algorithm>
#include <cmath>
#include <optional>

namespace
{

std::optional<bool> portalDark;

std::optional<uint> colorScheme(const QDBusMessage &reply)
{
    if (reply.type() != QDBusMessage::ReplyMessage || reply.arguments().isEmpty()) return std::nullopt;
    QVariant value = reply.arguments().at(0);
    while (value.metaType() == QMetaType::fromType<QDBusVariant>()) value = value.value<QDBusVariant>().variant();
    bool ok = false;
    const uint scheme = value.toUInt(&ok);
    return ok ? std::optional(scheme) : std::nullopt;
}

void askPortal(const QString &method = QStringLiteral("ReadOne"))
{
    QDBusMessage call = QDBusMessage::createMethodCall(QStringLiteral("org.freedesktop.portal.Desktop"), QStringLiteral("/org/freedesktop/portal/desktop"),
                                                       QStringLiteral("org.freedesktop.portal.Settings"), method);
    call << QStringLiteral("org.freedesktop.appearance") << QStringLiteral("color-scheme");
    auto *watcher = new QDBusPendingCallWatcher(QDBusConnection::sessionBus().asyncCall(call, 1000));
    QObject::connect(watcher, &QDBusPendingCallWatcher::finished, [method](QDBusPendingCallWatcher *finished) {
        finished->deleteLater();
        if (const std::optional<uint> scheme = colorScheme(finished->reply())) portalDark = *scheme == 1;
        else if (method == QLatin1String("ReadOne")) askPortal(QStringLiteral("Read"));
    });
}

}

static QPalette paletteOf(const QColor &window, const QColor &windowText, const QColor &base, const QColor &text, const QColor &button, const QColor &buttonText,
                          const QColor &highlight, const QColor &highlightedText)
{
    QPalette palette(button, window);
    palette.setColor(QPalette::Window, window);
    palette.setColor(QPalette::WindowText, windowText);
    palette.setColor(QPalette::Base, base);
    palette.setColor(QPalette::AlternateBase, window);
    palette.setColor(QPalette::Text, text);
    palette.setColor(QPalette::Button, button);
    palette.setColor(QPalette::ButtonText, buttonText);
    palette.setColor(QPalette::Highlight, highlight);
    palette.setColor(QPalette::HighlightedText, highlightedText);
    palette.setColor(QPalette::ToolTipBase, window);
    palette.setColor(QPalette::ToolTipText, windowText);
    QColor placeholder = text;
    placeholder.setAlphaF(0.5);
    palette.setColor(QPalette::PlaceholderText, placeholder);
    for (const QPalette::ColorRole role : {QPalette::WindowText, QPalette::Text, QPalette::ButtonText}) {
        QColor disabled = palette.color(role);
        disabled.setAlphaF(0.4);
        palette.setColor(QPalette::Disabled, role, disabled);
    }
    return palette;
}

QPalette breezePalette(bool dark)
{
    if (dark)
        return paletteOf(QColor(32, 35, 38), QColor(252, 252, 252), QColor(20, 22, 24), QColor(252, 252, 252), QColor(41, 44, 48), QColor(252, 252, 252),
                         QColor(61, 174, 233), QColor(252, 252, 252));
    return paletteOf(QColor(239, 240, 241), QColor(35, 38, 41), QColor(255, 255, 255), QColor(35, 38, 41), QColor(252, 252, 252), QColor(35, 38, 41),
                     QColor(61, 174, 233), QColor(252, 252, 252));
}

QPalette paletteFromKdeGlobals(const QString &text)
{
    const QPalette base = breezePalette(false);
    QHash<QString, QColor> colors;
    QString section;
    for (const QString &raw : text.split(QLatin1Char('\n'))) {
        const QString line = raw.trimmed();
        if (line.startsWith(QLatin1Char('['))) {
            section = line;
            continue;
        }
        const qsizetype equals = line.indexOf(QLatin1Char('='));
        if (equals < 0) continue;
        const QStringList rgb = line.mid(equals + 1).split(QLatin1Char(','));
        if (rgb.size() < 3) continue;
        colors.insert(section + line.left(equals).trimmed(), QColor(rgb.at(0).trimmed().toInt(), rgb.at(1).trimmed().toInt(), rgb.at(2).trimmed().toInt()));
    }
    const auto pick = [&colors, &base](const char *key, QPalette::ColorRole role) { return colors.value(QLatin1String(key), base.color(role)); };
    const QColor window = pick("[Colors:Window]BackgroundNormal", QPalette::Window);
    const QColor windowText = pick("[Colors:Window]ForegroundNormal", QPalette::WindowText);
    return paletteOf(window, windowText, colors.value(QStringLiteral("[Colors:View]BackgroundNormal"), window.lighter(110)),
                     colors.value(QStringLiteral("[Colors:View]ForegroundNormal"), windowText), colors.value(QStringLiteral("[Colors:Button]BackgroundNormal"), window),
                     colors.value(QStringLiteral("[Colors:Button]ForegroundNormal"), windowText), pick("[Colors:Selection]BackgroundNormal", QPalette::Highlight),
                     pick("[Colors:Selection]ForegroundNormal", QPalette::HighlightedText));
}

static qreal contrast(const QColor &a, const QColor &b)
{
    const auto luminance = [](const QColor &color) {
        const auto channel = [](qreal c) { return c <= 0.03928 ? c / 12.92 : std::pow((c + 0.055) / 1.055, 2.4); };
        return 0.2126 * channel(color.redF()) + 0.7152 * channel(color.greenF()) + 0.0722 * channel(color.blueF());
    };
    const qreal x = luminance(a) + 0.05;
    const qreal y = luminance(b) + 0.05;
    return std::max(x, y) / std::min(x, y);
}

std::optional<QPalette> paletteFromOmarchyColors(const QString &text)
{
    QHash<QString, QColor> colors;
    for (const QString &raw : text.split(QLatin1Char('\n'))) {
        const qsizetype equals = raw.indexOf(QLatin1Char('='));
        if (equals < 0) continue;
        QString value = raw.mid(equals + 1).trimmed();
        if (value.size() >= 2 && value.startsWith(QLatin1Char('"'))) value = value.mid(1, value.indexOf(QLatin1Char('"'), 1) - 1);
        const QColor color = QColor::fromString(value);
        if (color.isValid()) colors.insert(raw.left(equals).trimmed(), color);
    }
    const QColor background = colors.value(QStringLiteral("background"));
    const QColor foreground = colors.value(QStringLiteral("foreground"));
    if (!background.isValid() || !foreground.isValid()) return std::nullopt;
    QColor highlight = colors.value(QStringLiteral("accent"));
    if (!highlight.isValid()) highlight = colors.value(QStringLiteral("selection_background"), colors.value(QStringLiteral("color4"), foreground));
    const QColor highlighted = contrast(highlight, background) >= contrast(highlight, foreground) ? background : foreground;
    return paletteOf(background, foreground, background, foreground, background, foreground, highlight, highlighted);
}

static bool onHyprland()
{
    return qEnvironmentVariableIsSet("HYPRLAND_INSTANCE_SIGNATURE") || qEnvironmentVariable("XDG_CURRENT_DESKTOP").contains(QLatin1String("Hyprland"));
}

QPalette popupPalette(Theme theme)
{
    if (theme == Theme::System) return desktopPalette();
    return breezePalette(theme == Theme::Dark);
}

QPalette desktopPalette()
{
    QString config = qEnvironmentVariable("XDG_CONFIG_HOME");
    if (!config.startsWith(QLatin1Char('/'))) config = QDir::homePath() + QStringLiteral("/.config");
    if (onHyprland()) {
        for (const char *theme : {"/.local/state/omarchy/current/theme/colors.toml", "/.config/omarchy/current/theme/colors.toml"}) {
            QFile omarchy(QDir::homePath() + QLatin1String(theme));
            if (omarchy.open(QIODevice::ReadOnly))
                if (const std::optional<QPalette> palette = paletteFromOmarchyColors(QString::fromUtf8(omarchy.readAll()))) return *palette;
        }
    }
    QFile file(config + QStringLiteral("/kdeglobals"));
    if (file.open(QIODevice::ReadOnly)) {
        const QString text = QString::fromUtf8(file.readAll());
        if (text.contains(QLatin1String("[Colors:Window]"))) return paletteFromKdeGlobals(text);
    }
    askPortal();
    return breezePalette(portalDark.value_or(false));
}
