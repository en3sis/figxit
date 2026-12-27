#pragma once

#include "../locator.h"

#include <QByteArray>
#include <QLocalSocket>
#include <QTimer>

class HyprlandLocator : public WindowLocator
{
    Q_OBJECT

public:
    explicit HyprlandLocator(const QString &name, QObject *parent = nullptr);

    static bool available();

    bool start() override;
    std::optional<WindowInfo> active() const override;
    void follow(bool on) override;

private:
    void read();
    void refresh();
    void readMonitors();
    void quietLayer();
    std::optional<WindowInfo> query() const;

    QLocalSocket m_events;
    QByteArray m_pending;
    QByteArray m_monitors;
    QTimer m_refresh;
    QTimer m_follow;
    mutable std::optional<WindowInfo> m_active;
};
