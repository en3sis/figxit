#include "preferences.h"

#include <QDir>
#include <QSettings>

QString Preferences::standardConfig()
{
    const QString config = qEnvironmentVariable("XDG_CONFIG_HOME");
    return (config.startsWith(QLatin1Char('/')) ? config : QDir::homePath() + QStringLiteral("/.config")) + QStringLiteral("/figxit");
}

Preferences::Preferences(QString config)
    : m_config(std::move(config))
{
}

QString Preferences::value(const QString &key, const QString &fallback) const
{
    return QSettings(m_config + QStringLiteral("/helper.conf"), QSettings::IniFormat).value(key, fallback).toString();
}

Theme Preferences::theme() const
{
    const QString theme = value(QStringLiteral("theme"), QStringLiteral("system"));
    if (theme == QLatin1String("light")) return Theme::Light;
    if (theme == QLatin1String("dark")) return Theme::Dark;
    return Theme::System;
}

bool Preferences::compact() const
{
    return value(QStringLiteral("compact"), QStringLiteral("false")) == QLatin1String("true");
}
