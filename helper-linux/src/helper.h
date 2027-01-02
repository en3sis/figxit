#pragma once

#include "focus.h"
#include "locator.h"
#include "owners.h"
#include "placement.h"
#include "popup.h"
#include "protocol.h"
#include "surface.h"

#include <QByteArray>
#include <QObject>
#include <QRectF>
#include <QString>
#include <memory>
#include <optional>

class QScreen;

class Helper : public QObject
{
    Q_OBJECT

public:
    struct Backends {
        std::unique_ptr<PopupSurface> surface;
        std::unique_ptr<WindowLocator> locator;
        std::unique_ptr<FocusTracker> focus;
    };

    Helper(ListWindow *window, Backends backends);

    QByteArray handle(const QByteArray &line, qintptr client = 0);
    void closed(qintptr client);
    void setPreferences(const Preferences *preferences);

Q_SIGNALS:
    void shown(int id, int dropped, int rows);
    void hidden(int id);
    void quitRequested();

private:
    struct Shown {
        std::optional<WindowInfo> window;
        Grid grid;
        Rows rows;
        QString focus;
        int id = 0;
        qintptr client = 0;
    };

    struct Located {
        Fit fitted;
        std::optional<QRectF> area;
        qreal scale = 1;
        QScreen *screen = nullptr;
    };

    Located locate(const Grid &grid, const WindowInfo &target);
    QByteArray probe(const std::optional<Grid> &grid);
    QString place(bool fit = false);
    void windowChanged();
    void focusChanged();
    void forget(bool tellEngine);

    std::unique_ptr<PopupSurface> m_surface;
    std::unique_ptr<WindowLocator> m_locator;
    std::unique_ptr<FocusTracker> m_focus;
    Popup m_popup;
    std::optional<Shown> m_shown;
    WindowOwners m_owners;
    QJsonObject m_geometry;
};
