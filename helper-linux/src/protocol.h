#pragma once

#include <QByteArray>
#include <QJsonObject>
#include <QList>
#include <QSet>
#include <QString>
#include <optional>

class QRectF;
struct Placement;

struct Grid {
    int cols = 0;
    int rows = 0;
    int col = 0;
    int row = 0;
    std::optional<double> cellPxW;
    std::optional<double> cellPxH;
    std::optional<double> padX;
    std::optional<double> padY;
    QString balance;
    bool pane = false;
    bool right = false;
};

struct Item {
    QString label;
    QString detail;
    QString icon;
    QString tint;
    QString group;
    QSet<int> hits;
    QString action = {};
};

struct Rows {
    QList<Item> items;
    QString note;
    int selected = 0;
    int first = 0;
    int total = 0;
    QString longest = {};
    bool fixed = false;
};

struct Request {
    QString cmd;
    int id = 0;
    qint64 pid = 0;
    std::optional<Grid> grid;
    std::optional<QList<Item>> items;
    QString longest;
    QString note;
    int selected = 0;
    int first = 0;
    bool fixed = false;
    std::optional<int> total;

    static std::optional<Request> parse(const QByteArray &line);
    static std::optional<int> idOf(const QByteArray &line);
};

QList<Item> parseItems(const QByteArray &json);
QByteArray popupEvent(const QString &event, int id);

QByteArray shownEvent(int id, int dropped, int rows);
QByteArray statusReply(bool ok, const QString &error = {});

QJsonObject rectJson(const QRectF &rect);
QJsonObject placementJson(const Placement &placement);
