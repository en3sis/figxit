#include "preferences.h"

#include <QDir>
#include <QFile>

QStringList Preferences::standardFiles()
{
    const QString system = qEnvironmentVariable("FIGXIT_SYSTEM_CONFIG", QStringLiteral("/etc/figxit/config"));
    if (qEnvironmentVariableIsSet("FIGXIT_CONFIG")) return {system, qEnvironmentVariable("FIGXIT_CONFIG")};
    const QString config = qEnvironmentVariable("XDG_CONFIG_HOME");
    return {system, (config.startsWith(QLatin1Char('/')) ? config : QDir::homePath() + QStringLiteral("/.config")) + QStringLiteral("/figxit/config")};
}

Preferences::Preferences(QStringList files)
    : m_files(std::move(files))
{
}

QString Preferences::value(const QString &key, const QStringList &allowed) const
{
    QString found = allowed.first();
    for (const QString &path : m_files) {
        QFile file(path);
        if (!file.open(QIODevice::ReadOnly)) continue;
        for (const QString &raw : QString::fromUtf8(file.readAll()).split(QLatin1Char('\n'))) {
            const QString line = raw.section(QLatin1Char('#'), 0, 0);
            const QString given = line.section(QLatin1Char('='), 1).trimmed();
            if (line.section(QLatin1Char('='), 0, 0).trimmed() == key && allowed.contains(given)) found = given;
        }
    }
    return found;
}

Theme Preferences::theme() const
{
    const QString theme = value(QStringLiteral("popup-theme"), {QStringLiteral("system"), QStringLiteral("light"), QStringLiteral("dark")});
    if (theme == QLatin1String("light")) return Theme::Light;
    if (theme == QLatin1String("dark")) return Theme::Dark;
    return Theme::System;
}

bool Preferences::compact() const
{
    return value(QStringLiteral("compact"), {QStringLiteral("off"), QStringLiteral("on")}) == QLatin1String("on");
}
