"""Nâng cấp lược đồ SQLite cho cơ sở dữ liệu tạo từ bản cũ.

`create_all` chỉ tạo bảng còn thiếu, không đổi ràng buộc CHECK của bảng đã có.
SQLite không sửa được CHECK tại chỗ nên dựng lại bảng theo quy trình của SQLite
(tạo bảng mới, chép dữ liệu, xoá bảng cũ, đổi tên) trong một giao dịch.
"""

from sqlalchemy import Engine, Table
from sqlalchemy.schema import CreateIndex, CreateTable

from apps.manage_api.models import PlaySession, Product, SessionItem, Venue, WheelPrize


def _table_sql(conn, name: str) -> str | None:
    return conn.exec_driver_sql("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).scalar()


def _rebuild(conn, table: Table) -> None:
    temp = f"{table.name}__new"
    old_cols = {row[1] for row in conn.exec_driver_sql(f'PRAGMA table_info("{table.name}")')}
    cols = ", ".join(f'"{c.name}"' for c in table.columns if c.name in old_cols)
    create = str(CreateTable(table).compile(dialect=conn.dialect)).replace(f"CREATE TABLE {table.name} ", f"CREATE TABLE {temp} ", 1)
    conn.exec_driver_sql(create)
    conn.exec_driver_sql(f'INSERT INTO "{temp}" ({cols}) SELECT {cols} FROM "{table.name}"')
    conn.exec_driver_sql(f'DROP TABLE "{table.name}"')
    conn.exec_driver_sql(f'ALTER TABLE "{temp}" RENAME TO "{table.name}"')
    for index in table.indexes:
        conn.exec_driver_sql(str(CreateIndex(index).compile(dialect=conn.dialect)))


# Cột thêm sau khi bảng đã có dữ liệu: chỉ ADD COLUMN, không đụng dữ liệu cũ.
ADDED_COLUMNS = [
    (PlaySession.__tablename__, "prepaid_amount", "INTEGER NOT NULL DEFAULT 0 CHECK (prepaid_amount >= 0)"),
    # Quán có từ trước khi có gói: Cao cấp, để không mất tính năng đang dùng.
    (Venue.__tablename__, "plan", "VARCHAR(12) NOT NULL DEFAULT 'PREMIUM'"),
    (Venue.__tablename__, "plan_expires_at", "DATE"),
    (Product.__tablename__, "tax_group", "VARCHAR(16)"),
    (SessionItem.__tablename__, "tax_group_snapshot", "VARCHAR(16)"),
]


def _add_missing_columns(conn) -> None:
    for table, column, ddl in ADDED_COLUMNS:
        cols = {row[1] for row in conn.exec_driver_sql(f'PRAGMA table_info("{table}")')}
        if cols and column not in cols:
            conn.exec_driver_sql(f'ALTER TABLE "{table}" ADD COLUMN "{column}" {ddl}')
    conn.commit()


def upgrade_schema(engine: Engine) -> None:
    """Chạy được nhiều lần: bảng đã đúng thì không làm gì."""
    if engine.dialect.name != "sqlite":
        return
    with engine.connect() as conn:
        _add_missing_columns(conn)
        sql = _table_sql(conn, WheelPrize.__tablename__)
        conn.commit()
        if sql is None or "'gift'" in sql:
            return
        conn.exec_driver_sql("PRAGMA foreign_keys=OFF")  # chỉ đổi được ngoài giao dịch
        conn.commit()
        try:
            with conn.begin():
                conn.exec_driver_sql("BEGIN")  # pysqlite không tự mở giao dịch trước DDL
                _rebuild(conn, WheelPrize.__table__)
                problems = conn.exec_driver_sql("PRAGMA foreign_key_check").fetchall()
                if problems:
                    raise RuntimeError(f"Nâng cấp bảng wheel_prizes làm hỏng khoá ngoại: {problems[:3]}")
        finally:
            conn.exec_driver_sql("PRAGMA foreign_keys=ON")
            conn.commit()
