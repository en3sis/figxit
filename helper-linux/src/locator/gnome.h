#pragma once

#include "../locator.h"

class GnomeLocator : public WindowLocator
{
    Q_OBJECT

public:
    explicit GnomeLocator(const QString &name, QObject *parent = nullptr);

    static bool available();

    bool start() override;
    std::optional<WindowInfo> active() const override;

private Q_SLOTS:
    void windowChanged(const QString &json);

private:
    std::optional<WindowInfo> m_active;
};
