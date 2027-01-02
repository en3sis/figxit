#include "protocol.h"
#include "placement.h"

#include <QJsonArray>
#include <QJsonDocument>
#include <QRectF>
#include <cmath>

static std::optional<double> number(const QJsonObject &object, const char *key)
{
    const QJsonValue value = object.value(QLatin1String(key));
    return value.isDouble() ? std::optional(value.toDouble()) : std::nullopt;
}

static bool valid(const Grid &grid)
{
    const auto within = [](int value, int low, int high) { return value >= low && value <= high; };
    const auto size = [](double value) { return std::isfinite(value) && value >= 0; };
    return within(grid.cols, 1, 10000) && within(grid.rows, 1, 10000) && within(grid.col, 0, grid.cols) && within(grid.row, 0, grid.rows)
        && size(grid.cellPxW.value_or(0)) && size(grid.cellPxH.value_or(0)) && size(grid.padX) && size(grid.padY);
}

static Grid gridFrom(const QJsonObject &object)
{
    Grid grid;
    grid.cols = object.value(QLatin1String("cols")).toInt();
    grid.rows = object.value(QLatin1String("rows")).toInt();
    grid.col = object.value(QLatin1String("col")).toInt();
    grid.row = object.value(QLatin1String("row")).toInt();
    grid.cellPxW = number(object, "cellPxW");
    grid.cellPxH = number(object, "cellPxH");
    grid.padX = object.value(QLatin1String("padX")).toDouble();
    grid.padY = object.value(QLatin1String("padY")).toDouble();
    grid.balance = object.value(QLatin1String("balance")).toString();
    grid.pane = object.value(QLatin1String("pane")).toBool();
    grid.right = object.value(QLatin1String("right")).toBool();
    return grid;
}

static QList<Item> itemsFrom(const QJsonArray &array)
{
    QList<Item> items;
    items.reserve(array.size());
    for (const QJsonValue &value : array) {
        const QJsonObject object = value.toObject();
        QSet<int> hits;
        for (const QJsonValue &hit : object.value(QLatin1String("hits")).toArray()) hits.insert(hit.toInt(-1));
        items.append({
            object.value(QLatin1String("label")).toString(),
            object.value(QLatin1String("detail")).toString(),
            object.value(QLatin1String("icon")).toString(),
            object.value(QLatin1String("tint")).toString(),
            object.value(QLatin1String("group")).toString(),
            hits,
            object.value(QLatin1String("action")).toString(),
        });
    }
    return items;
}

std::optional<Request> Request::parse(const QByteArray &line)
{
    QJsonParseError error;
    const QJsonDocument document = QJsonDocument::fromJson(line, &error);
    if (error.error != QJsonParseError::NoError || !document.isObject()) return std::nullopt;
    const QJsonObject object = document.object();
    const QJsonValue cmd = object.value(QLatin1String("cmd"));
    if (!cmd.isString()) return std::nullopt;

    Request request;
    request.cmd = cmd.toString();
    request.id = object.value(QLatin1String("id")).toInt(0);
    request.pid = object.value(QLatin1String("client")).toInteger(object.value(QLatin1String("pid")).toInteger());
    if (object.value(QLatin1String("grid")).isObject()) request.grid = gridFrom(object.value(QLatin1String("grid")).toObject());
    if (request.grid && !valid(*request.grid)) return std::nullopt;
    if (object.value(QLatin1String("items")).isArray()) request.items = itemsFrom(object.value(QLatin1String("items")).toArray());
    request.longest = object.value(QLatin1String("longest")).toString();
    request.note = object.value(QLatin1String("note")).toString();
    request.selected = object.value(QLatin1String("selected")).toInt(0);
    request.fixed = object.value(QLatin1String("fixed")).toBool(false);
    request.first = object.value(QLatin1String("first")).toInt(0);
    if (object.value(QLatin1String("total")).isDouble()) request.total = object.value(QLatin1String("total")).toInt();
    return request;
}

std::optional<int> Request::idOf(const QByteArray &line)
{
    const QJsonValue id = QJsonDocument::fromJson(line).object().value(QLatin1String("id"));
    return id.isDouble() ? std::optional(id.toInt()) : std::nullopt;
}

QList<Item> parseItems(const QByteArray &json)
{
    return itemsFrom(QJsonDocument::fromJson(json).array());
}

QByteArray popupEvent(const QString &event, int id)
{
    return QJsonDocument(QJsonObject{{QStringLiteral("event"), event}, {QStringLiteral("id"), id}}).toJson(QJsonDocument::Compact);
}

QByteArray shownEvent(int id, int dropped, int rows)
{
    return QJsonDocument(QJsonObject{{QStringLiteral("event"), QStringLiteral("shown")},
                                     {QStringLiteral("id"), id},
                                     {QStringLiteral("dropped"), dropped},
                                     {QStringLiteral("rows"), rows}})
        .toJson(QJsonDocument::Compact);
}

QByteArray statusReply(bool ok, const QString &error)
{
    QJsonObject reply{{QStringLiteral("ok"), ok}};
    if (!error.isEmpty()) reply.insert(QStringLiteral("error"), error);
    return QJsonDocument(reply).toJson(QJsonDocument::Compact);
}

QJsonObject rectJson(const QRectF &rect)
{
    return {{QStringLiteral("x"), rect.x()}, {QStringLiteral("y"), rect.y()}, {QStringLiteral("w"), rect.width()}, {QStringLiteral("h"), rect.height()}};
}

QJsonObject placementJson(const Placement &placement)
{
    return {
        {QStringLiteral("source"), placement.source},
        {QStringLiteral("surface"), rectJson(placement.surface)},
        {QStringLiteral("cellW"), placement.cellW},
        {QStringLiteral("cellH"), placement.cellH},
        {QStringLiteral("x"), placement.x},
        {QStringLiteral("yTop"), placement.yTop},
        {QStringLiteral("yBelow"), placement.yBelow},
    };
}
