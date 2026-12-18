#include "theme.h"

#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusPendingCallWatcher>
#include <QDBusVariant>
#include <QDir>
#include <QFile>
#include <QHash>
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

QPalette popupPalette(Theme theme)
{
    if (theme == Theme::System) return desktopPalette();
    return breezePalette(theme == Theme::Dark);
}

QPalette desktopPalette()
{
    QString config = qEnvironmentVariable("XDG_CONFIG_HOME");
    if (!config.startsWith(QLatin1Char('/'))) config = QDir::homePath() + QStringLiteral("/.config");
    QFile file(config + QStringLiteral("/kdeglobals"));
    if (file.open(QIODevice::ReadOnly)) {
        const QString text = QString::fromUtf8(file.readAll());
        if (text.contains(QLatin1String("[Colors:Window]"))) return paletteFromKdeGlobals(text);
    }
    askPortal();
    return breezePalette(portalDark.value_or(false));
}
