#include "tray.h"
#include "theme.h"

#include <QPainter>
#include <QPainterPath>
#include <QPixmap>

Tray::Tray(QObject *parent)
    : QObject(parent)
{
    m_update = m_menu.addAction(QString(), this, &Tray::updateRequested);
    m_update->setVisible(false);
    m_menu.addAction(QStringLiteral("Settings…"), this, &Tray::settingsRequested);
    m_menu.addAction(QStringLiteral("Check for Updates…"), this, &Tray::checkRequested);
    m_menu.addSeparator();
    m_menu.addAction(QStringLiteral("Quit Figxit"), this, &Tray::quitRequested);
    m_icon.setIcon(glyph(desktopPalette().color(QPalette::WindowText)));
    m_icon.setToolTip(QStringLiteral("Figxit"));
    m_icon.setContextMenu(&m_menu);
    connect(&m_icon, &QSystemTrayIcon::activated, this, [this](QSystemTrayIcon::ActivationReason reason) {
        if (reason == QSystemTrayIcon::Trigger) Q_EMIT settingsRequested();
    });
    connect(&m_icon, &QSystemTrayIcon::messageClicked, this, [this] {
        if (m_update->isVisible()) Q_EMIT updateRequested();
    });
}

void Tray::offerUpdate(const QString &version)
{
    m_update->setText(QStringLiteral("Update to %1").arg(version));
    m_update->setVisible(true);
}

void Tray::notify(const QString &title, const QString &text)
{
    m_icon.showMessage(title, text, glyph(desktopPalette().color(QPalette::WindowText)));
}

void Tray::setVisible(bool visible)
{
    m_icon.setVisible(visible);
}

QIcon Tray::glyph(const QColor &color)
{
    QIcon icon;
    for (int side : {16, 22, 32, 44, 64}) {
        QPixmap pixmap(side, side);
        pixmap.fill(Qt::transparent);
        QPainter painter(&pixmap);
        painter.setRenderHint(QPainter::Antialiasing);
        painter.scale(side / 18.0, side / 18.0);
        QPainterPath chevron;
        chevron.moveTo(2.6, 4.8);
        chevron.lineTo(6.8, 9);
        chevron.lineTo(2.6, 13.2);
        painter.setPen(QPen(color, 2, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin));
        painter.drawPath(chevron);
        painter.setPen(Qt::NoPen);
        const struct { qreal y, width, alpha; } rows[] = {{3.7, 5, 0.5}, {7.9, 7.4, 1}, {12.1, 6, 0.5}};
        for (const auto &row : rows) {
            QColor fill = color;
            fill.setAlphaF(row.alpha);
            painter.setBrush(fill);
            painter.drawRoundedRect(QRectF(9.6, row.y, row.width, 2.2), 1.1, 1.1);
        }
        painter.end();
        icon.addPixmap(pixmap);
    }
    return icon;
}
