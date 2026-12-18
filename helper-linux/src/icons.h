#pragma once

#include <QColor>
#include <QImage>
#include <QString>

QString iconDirectory();

QString iconFile(const QString &directory, const QString &name);

bool wantsDarkGlyph(const QColor &tint);

QImage iconGlyph(const QString &file, bool dark, qreal pixelRatio, qreal box = 13);
