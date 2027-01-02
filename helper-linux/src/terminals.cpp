#include "terminals.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QHash>
#include <QRegularExpression>
#include <sys/stat.h>

namespace
{

struct Known {
    const char *appId;
    const char *program;
    bool devicePixels;
    qreal spareAbove;
    const char *config;
    QPointF (*padding)(const QString &);
};

const Known known[] = {
    {"com.mitchellh.ghostty", "ghostty", true, 0, "ghostty/config", &ghosttyPadding},
    {"foot", "foot", true, 0, "foot/foot.ini", &footPadding},
    {"footclient", "footclient", true, 0, "foot/foot.ini", &footPadding},
    {"Alacritty", "alacritty", true, 0, "alacritty/alacritty.toml", &alacrittyPadding},
    {"kitty", "kitty", true, 0.5, "kitty/kitty.conf", &kittyPadding},
};

QString configPath(const char *path)
{
    QString config = qEnvironmentVariable("XDG_CONFIG_HOME");
    if (!config.startsWith(QLatin1Char('/'))) config = QDir::homePath() + QStringLiteral("/.config");
    return config + QLatin1Char('/') + QLatin1String(path);
}

QString lastMatch(const QString &text, const QString &pattern)
{
    QString value;
    QRegularExpressionMatchIterator matches = QRegularExpression(pattern, QRegularExpression::MultilineOption).globalMatch(text);
    while (matches.hasNext()) value = matches.next().captured(1);
    return value;
}

}

TerminalProfile terminalProfile(const QString &appId, const QString &program)
{
    const auto profile = [](const Known &terminal) {
        struct Cache {
            QString path;
            struct stat stamp{};
            TerminalProfile profile;
        };
        static QHash<QString, Cache> profiles;
        QString path = configPath(terminal.config);
        if (terminal.padding == &ghosttyPadding && QFileInfo::exists(path + ".ghostty")) path += ".ghostty";
        Cache &cached = profiles[QLatin1String(terminal.program)];
        struct stat stamp{};
        stat(QFile::encodeName(path).constData(), &stamp);
        if (cached.path == path && cached.stamp.st_ino == stamp.st_ino && cached.stamp.st_size == stamp.st_size
            && cached.stamp.st_mtim.tv_sec == stamp.st_mtim.tv_sec && cached.stamp.st_mtim.tv_nsec == stamp.st_mtim.tv_nsec)
            return cached.profile;
        QFile file(path);
        const QString config = file.open(QIODevice::ReadOnly) ? QString::fromUtf8(file.readAll()) : QString();
        TerminalProfile result{terminal.devicePixels, terminal.padding(config), terminal.spareAbove, {}};
        if (terminal.padding == &ghosttyPadding)
            result.balance = lastMatch(config, QStringLiteral("^\\s*window-padding-balance\\s*=\\s*(true|equal|false)\\b"));
        cached = {path, stamp, result};
        return result;
    };
    for (const Known &terminal : known)
        if (appId == QLatin1String(terminal.appId)) return profile(terminal);
    for (const Known &terminal : known)
        if (program == QLatin1String(terminal.program)) return profile(terminal);
    return {};
}

QString programOf(qint64 pid)
{
    return QFileInfo(QFile::symLinkTarget(QStringLiteral("/proc/%1/exe").arg(pid))).fileName();
}

QPointF footPadding(const QString &ini)
{
    QString section;
    QPointF pad;
    for (const QString &raw : ini.split(QLatin1Char('\n'))) {
        const QString line = raw.trimmed();
        if (line.startsWith(QLatin1Char('['))) section = line;
        if (!section.isEmpty() && section != QLatin1String("[main]")) continue;
        static const QRegularExpression padLine(QStringLiteral("^pad\\s*=\\s*(\\d+)x(\\d+)"));
        const QRegularExpressionMatch match = padLine.match(line);
        if (match.hasMatch()) pad = QPointF(match.captured(1).toDouble(), match.captured(2).toDouble());
    }
    return pad;
}

QPointF alacrittyPadding(const QString &toml)
{
    const QString block = lastMatch(toml, QStringLiteral("^\\s*padding\\s*=\\s*\\{([^}]*)\\}"));
    const auto axis = [&](QLatin1Char name) {
        QString value = lastMatch(toml, QStringLiteral("^\\s*padding\\.%1\\s*=\\s*(\\d+)").arg(name));
        if (value.isEmpty()) value = lastMatch(block, QStringLiteral("\\b%1\\s*=\\s*(\\d+)").arg(name));
        return value.toDouble();
    };
    return QPointF(axis(QLatin1Char('x')), axis(QLatin1Char('y')));
}

QPointF kittyPadding(const QString &conf)
{
    const QStringList values = lastMatch(conf, QStringLiteral("^\\s*window_padding_width\\s+([\\d. ]+)")).split(QLatin1Char(' '), Qt::SkipEmptyParts);
    if (values.isEmpty()) return {};
    const qreal vertical = values.at(0).toDouble() * 4 / 3;
    const qreal horizontal = values.size() > 1 ? values.at(1).toDouble() * 4 / 3 : vertical;
    return QPointF(horizontal, vertical);
}

QPointF ghosttyPadding(const QString &config)
{
    const QString x = lastMatch(config, QStringLiteral("^\\s*window-padding-x\\s*=\\s*(\\d+)"));
    const QString y = lastMatch(config, QStringLiteral("^\\s*window-padding-y\\s*=\\s*(\\d+)"));
    const auto pixels = [](const QString &points) { return (points.isEmpty() ? 2u : points.toUInt()) * 4 / 3; };
    return QPointF(pixels(x), pixels(y));
}
