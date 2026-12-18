#pragma once

#include <QDateTime>
#include <QString>

enum class Theme { System, Light, Dark };

struct PreferencePaths {
    QString config;
    QString state;
    QString autostart;

    static PreferencePaths standard();
};

class Preferences
{
public:
    explicit Preferences(PreferencePaths paths = PreferencePaths::standard());

    Theme theme() const;
    void setTheme(Theme theme);
    bool compact() const;
    void setCompact(bool compact);
    bool tray() const;
    void setTray(bool tray);
    bool enterRuns() const;
    void setEnterRuns(bool runs);
    bool checksUpdates() const;
    void setChecksUpdates(bool checks);
    QDateTime lastUpdateCheck() const;
    void setLastUpdateCheck(const QDateTime &when);
    bool startsAtLogin() const;
    bool setStartsAtLogin(bool starts, const QString &engine);

private:
    QString value(const QString &key, const QString &fallback) const;
    void setValue(const QString &key, const QString &value);
    QString enterFlag() const;
    QString autostartFile() const;

    PreferencePaths m_paths;
};
