#pragma once

#include <QPointF>
#include <QString>

struct TerminalProfile {
    bool devicePixels = false;
    QPointF padding;
    qreal spareAbove = 1;
    QString balance;
};

TerminalProfile terminalProfile(const QString &appId, const QString &program);
QString programOf(qint64 pid);

QPointF footPadding(const QString &ini);
QPointF alacrittyPadding(const QString &toml);
QPointF kittyPadding(const QString &conf);
QPointF ghosttyPadding(const QString &config);
