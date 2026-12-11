#include "icons.h"

#include <QCoreApplication>
#include <QHash>
#include <QPainter>
#include <QSvgRenderer>
#include <algorithm>
#include <cmath>

QString iconDirectory()
{
    const QString override = qEnvironmentVariable("FIGXIT_ICONS");
    if (!override.isEmpty()) return override;
    return QCoreApplication::applicationDirPath() + QStringLiteral("/../Resources/icons");
}

QString iconFile(const QString &directory, const QString &name)
{
    if (name.startsWith(QLatin1String("sf:"))) return directory + QStringLiteral("/sf/") + name.mid(3) + QStringLiteral(".svg");
    if (name.startsWith(QLatin1String("brand:"))) return directory + QLatin1Char('/') + name.mid(6) + QStringLiteral(".svg");
    return {};
}

bool wantsDarkGlyph(const QColor &tint)
{
    return 0.2126 * tint.redF() + 0.7152 * tint.greenF() + 0.0722 * tint.blueF() > 0.72;
}

QImage iconGlyph(const QString &file, bool dark, qreal pixelRatio, qreal box)
{
    static QHash<QString, QImage> cache;
    const QString key = file + (dark ? QStringLiteral("|dark|") : QStringLiteral("|light|")) + QString::number(pixelRatio) + QLatin1Char('|') + QString::number(box);
    const auto hit = cache.constFind(key);
    if (hit != cache.constEnd()) return *hit;

    QImage glyph;
    QSvgRenderer svg(file);
    if (!file.isEmpty() && svg.isValid()) {
        const QSizeF natural = svg.viewBoxF().size();
        const qreal scale = box / std::max({natural.width(), natural.height(), qreal(1)});
        glyph = QImage(QSize(std::lround(natural.width() * scale * pixelRatio), std::lround(natural.height() * scale * pixelRatio)),
                       QImage::Format_ARGB32_Premultiplied);
        glyph.fill(Qt::transparent);
        QPainter painter(&glyph);
        painter.setRenderHint(QPainter::Antialiasing);
        svg.render(&painter);
        painter.setCompositionMode(QPainter::CompositionMode_SourceIn);
        painter.fillRect(glyph.rect(), dark ? QColor(0, 0, 0, 217) : QColor(Qt::white));
        painter.end();
        glyph.setDevicePixelRatio(pixelRatio);
    }
    cache.insert(key, glyph);
    return glyph;
}
