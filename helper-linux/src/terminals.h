#pragma once

#include <QPointF>
#include <QString>

struct TerminalProfile {
    bool devicePixels = false;
    QPointF padding;
    qreal spareAbove = 1;
};

TerminalProfile terminalProfile(const QString &appId);

QPointF footPadding(const QString &ini);
QPointF alacrittyPadding(const QString &toml);
QPointF kittyPadding(const QString &conf);
QPointF ghosttyPadding(const QString &config);
