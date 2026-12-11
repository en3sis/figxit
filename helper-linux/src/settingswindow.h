#pragma once

#include "preferences.h"

#include <QCheckBox>
#include <QComboBox>
#include <QLabel>
#include <QWidget>

class QVBoxLayout;

class SettingsWindow : public QWidget
{
    Q_OBJECT

public:
    SettingsWindow(Preferences *preferences, QString engine, bool accessibility);

    void reload();
    static QIcon appIcon();

Q_SIGNALS:
    void trayChanged(bool visible);

private:
    QVBoxLayout *section(const QString &title, QVBoxLayout *page);
    void row(QVBoxLayout *card, const QString &title, const QString &detail, QWidget *control);

    Preferences *m_preferences;
    QString m_engine;
    QCheckBox m_enter;
    QComboBox m_theme;
    QCheckBox m_compact;
    QLabel m_access;
    QCheckBox m_tray;
    QCheckBox m_login;
    QCheckBox m_updates;
};
