#include "preferences.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QSaveFile>
#include <QSettings>

static QString configHome()
{
    const QString config = qEnvironmentVariable("XDG_CONFIG_HOME");
    return config.startsWith(QLatin1Char('/')) ? config : QDir::homePath() + QStringLiteral("/.config");
}

static QString quoted(const QString &argument)
{
    QString escaped;
    for (const QChar c : argument) {
        if (c == QLatin1Char('"') || c == QLatin1Char('`') || c == QLatin1Char('$') || c == QLatin1Char('\\')) escaped += QStringLiteral("\\\\");
        escaped += c;
    }
    return QLatin1Char('"') + escaped + QLatin1Char('"');
}

PreferencePaths PreferencePaths::standard()
{
    const QString engine = qEnvironmentVariable("FIGXIT_SOCK");
    const QString state = engine.isEmpty() ? QDir::homePath() + QStringLiteral("/.local/state/figxit") : QFileInfo(engine).absolutePath();
    return {configHome() + QStringLiteral("/figxit"), state, configHome() + QStringLiteral("/autostart")};
}

Preferences::Preferences(PreferencePaths paths)
    : m_paths(std::move(paths))
{
}

QString Preferences::value(const QString &key, const QString &fallback) const
{
    return QSettings(m_paths.config + QStringLiteral("/helper.conf"), QSettings::IniFormat).value(key, fallback).toString();
}

void Preferences::setValue(const QString &key, const QString &value)
{
    QDir().mkpath(m_paths.config);
    QSettings settings(m_paths.config + QStringLiteral("/helper.conf"), QSettings::IniFormat);
    settings.setValue(key, value);
}

Theme Preferences::theme() const
{
    const QString theme = value(QStringLiteral("theme"), QStringLiteral("system"));
    if (theme == QLatin1String("light")) return Theme::Light;
    if (theme == QLatin1String("dark")) return Theme::Dark;
    return Theme::System;
}

void Preferences::setTheme(Theme theme)
{
    setValue(QStringLiteral("theme"), theme == Theme::Light ? QStringLiteral("light") : theme == Theme::Dark ? QStringLiteral("dark") : QStringLiteral("system"));
}

bool Preferences::compact() const
{
    return value(QStringLiteral("compact"), QStringLiteral("false")) == QLatin1String("true");
}

void Preferences::setCompact(bool compact)
{
    setValue(QStringLiteral("compact"), compact ? QStringLiteral("true") : QStringLiteral("false"));
}

bool Preferences::tray() const
{
    return value(QStringLiteral("tray"), QStringLiteral("false")) == QLatin1String("true");
}

void Preferences::setTray(bool tray)
{
    setValue(QStringLiteral("tray"), tray ? QStringLiteral("true") : QStringLiteral("false"));
}

bool Preferences::checksUpdates() const
{
    return value(QStringLiteral("updates"), QStringLiteral("true")) == QLatin1String("true");
}

void Preferences::setChecksUpdates(bool checks)
{
    setValue(QStringLiteral("updates"), checks ? QStringLiteral("true") : QStringLiteral("false"));
}

QDateTime Preferences::lastUpdateCheck() const
{
    return QDateTime::fromString(value(QStringLiteral("lastUpdateCheck"), QString()), Qt::ISODate);
}

void Preferences::setLastUpdateCheck(const QDateTime &when)
{
    setValue(QStringLiteral("lastUpdateCheck"), when.toUTC().toString(Qt::ISODate));
}

QString Preferences::enterFlag() const
{
    return m_paths.state + QStringLiteral("/enter-inserts");
}

bool Preferences::enterRuns() const
{
    return !QFileInfo::exists(enterFlag());
}

void Preferences::setEnterRuns(bool runs)
{
    if (runs) {
        QFile::remove(enterFlag());
        return;
    }
    QDir().mkpath(m_paths.state);
    QFile flag(enterFlag());
    if (flag.open(QIODevice::WriteOnly)) flag.close();
}

QString Preferences::autostartFile() const
{
    return m_paths.autostart + QStringLiteral("/figxit.desktop");
}

bool Preferences::startsAtLogin() const
{
    return QFileInfo::exists(autostartFile());
}

bool Preferences::setStartsAtLogin(bool starts, const QString &engine)
{
    if (!starts) return !QFileInfo::exists(autostartFile()) || QFile::remove(autostartFile());
    if (!QDir().mkpath(m_paths.autostart)) return false;
    QSaveFile file(autostartFile());
    if (!file.open(QIODevice::WriteOnly)) return false;
    file.write("[Desktop Entry]\nType=Application\nName=Figxit\nComment=Starts Figxit when you log in\n");
    file.write(QStringLiteral("Exec=%1 start\n").arg(quoted(engine)).toUtf8());
    file.write("NoDisplay=true\n");
    return file.commit();
}
