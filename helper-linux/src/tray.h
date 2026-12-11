#pragma once

#include <QIcon>
#include <QMenu>
#include <QObject>
#include <QSystemTrayIcon>

class Tray : public QObject
{
    Q_OBJECT

public:
    explicit Tray(QObject *parent = nullptr);

    void setVisible(bool visible);
    void offerUpdate(const QString &version);
    void notify(const QString &title, const QString &text);
    static QIcon glyph(const QColor &color);

Q_SIGNALS:
    void settingsRequested();
    void quitRequested();
    void checkRequested();
    void updateRequested();

private:
    QMenu m_menu;
    QAction *m_update = nullptr;
    QSystemTrayIcon m_icon;
};
