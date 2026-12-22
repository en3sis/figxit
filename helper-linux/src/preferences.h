#pragma once

#include <QString>
#include <QStringList>

enum class Theme { System, Light, Dark };

class Preferences
{
public:
    explicit Preferences(QStringList files = standardFiles());

    static QStringList standardFiles();
    Theme theme() const;
    bool compact() const;

private:
    QString value(const QString &key, const QStringList &allowed) const;

    QStringList m_files;
};
