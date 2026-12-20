#pragma once

#include <QString>

enum class Theme { System, Light, Dark };

class Preferences
{
public:
    explicit Preferences(QString config = standardConfig());

    static QString standardConfig();
    Theme theme() const;
    bool compact() const;

private:
    QString value(const QString &key, const QString &fallback) const;

    QString m_config;
};
