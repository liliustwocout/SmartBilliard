"""Kiểm tra tương thích schema giữa SQLAlchemy models và cơ sở dữ liệu SQLite hiện có.

Mở tệp SQLite ở chế độ chỉ đọc (mode=ro), tuyệt đối không ghi hay tạo tệp.
Dùng trước khi nâng cấp container trên VPS để chặn deploy nếu model đã đổi cột mà chưa có migration.

Ví dụ:  python scripts/manage_schema_check.py
        python scripts/manage_schema_check.py --db /data/manage.db
"""
import argparse
import sqlite3
import sys
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import MetaData  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402

from apps.manage_api.config import ROOT, ManageSettings  # noqa: E402
from apps.manage_api.models import Base  # noqa: E402
from apps.manage_api.schema_upgrade import ADDED_COLUMNS  # noqa: E402


@dataclass(frozen=True)
class SchemaReport:
    db_exists: bool = True
    missing_columns: tuple[str, ...] = ()
    extra_not_null_columns: tuple[str, ...] = ()
    upgradable_columns: tuple[str, ...] = ()

    @property
    def ok(self) -> bool:
        return not self.missing_columns and not self.extra_not_null_columns


def check_schema(
    db_path: Path,
    metadata: MetaData | None = None,
    auto_added_columns: set[tuple[str, str]] | None = None,
) -> SchemaReport:
    """So sánh bảng/cột trong DB SQLite (chỉ đọc) với `metadata` (mặc định `Base.metadata`).

    Quy tắc:
    - Tệp DB chưa tồn tại -> hợp lệ (deploy lần đầu).
    - Bảng mới có trong model nhưng chưa có trong DB -> hợp lệ (`create_all` sẽ tạo).
    - Cột thiếu đã khai báo trong `schema_upgrade.ADDED_COLUMNS` -> hợp lệ (`upgrade_schema` tự bổ sung khi khởi động) và ghi vào `upgradable_columns`.
    - Bảng đã có trong DB nhưng thiếu cột mà model cần -> lỗi.
    - Bảng đã có trong DB còn cột NOT NULL không có DEFAULT mà model không còn khai báo -> lỗi.
    """
    if not db_path.exists():
        return SchemaReport(db_exists=False)
    if not db_path.is_file():
        raise ValueError(f"Đường dẫn không phải tệp cơ sở dữ liệu: {db_path}")

    meta = Base.metadata if metadata is None else metadata
    upgradable_set = {(table, col) for table, col, _ in ADDED_COLUMNS} if auto_added_columns is None else auto_added_columns
    uri = f"{db_path.resolve().as_uri()}?mode=ro"
    missing: list[str] = []
    extra_not_null: list[str] = []
    upgradable: list[str] = []

    with closing(sqlite3.connect(uri, uri=True)) as conn:
        existing_tables = {
            row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        for table_name in sorted(meta.tables):
            if table_name not in existing_tables:
                continue
            table = meta.tables[table_name]
            safe_name = table_name.replace('"', '""')
            rows = conn.execute(f'PRAGMA table_info("{safe_name}")').fetchall()
            db_cols = {
                row[1]: (bool(row[3]), row[4])  # (notnull, dflt_value)
                for row in rows
            }
            model_cols = {col.name for col in table.columns}

            for col_name in sorted(model_cols - db_cols.keys()):
                if (table_name, col_name) in upgradable_set:
                    upgradable.append(f"{table_name}.{col_name}")
                else:
                    missing.append(f"{table_name}.{col_name}")

            for col_name in sorted(db_cols.keys() - model_cols):
                notnull, dflt_value = db_cols[col_name]
                if notnull and dflt_value is None:
                    extra_not_null.append(f"{table_name}.{col_name}")

    return SchemaReport(
        db_exists=True,
        missing_columns=tuple(missing),
        extra_not_null_columns=tuple(extra_not_null),
        upgradable_columns=tuple(upgradable),
    )


def resolve_db_path(db_arg: Path | None) -> Path:
    if db_arg is not None:
        return db_arg
    database = make_url(ManageSettings.from_env().database_url).database
    if not database or database == ":memory:":
        raise ValueError("Cơ sở dữ liệu trong bộ nhớ không kiểm tra được.")
    path = Path(database)
    return path if path.is_absolute() else ROOT / path


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--db", type=Path, help="Đường dẫn tệp .db (mặc định lấy từ MANAGE_DATABASE_URL)")
    args = parser.parse_args(argv)

    try:
        db_path = resolve_db_path(args.db)
        report = check_schema(db_path)
    except (OSError, ValueError, sqlite3.Error) as err:
        print(f"Lỗi kiểm tra schema: {err}", file=sys.stderr)
        return 1

    if not report.db_exists:
        print(f"Chưa có cơ sở dữ liệu ({db_path}); bỏ qua kiểm tra schema (triển khai lần đầu).")
        return 0

    if report.ok:
        if report.upgradable_columns:
            print(
                f"Schema tương thích ({db_path}); sẽ tự bổ sung cột khi khởi động: "
                f"{', '.join(report.upgradable_columns)}."
            )
        else:
            print(f"Schema tương thích ({db_path}).")
        return 0

    print(f"Lỗi: schema cơ sở dữ liệu ({db_path}) không tương thích với model hiện tại:", file=sys.stderr)
    if report.missing_columns:
        print("  Thiếu cột mà model yêu cầu:", file=sys.stderr)
        for item in report.missing_columns:
            print(f"    - {item}", file=sys.stderr)
    if report.extra_not_null_columns:
        print("  Cột NOT NULL không có DEFAULT còn trong DB nhưng không có trong model:", file=sys.stderr)
        for item in report.extra_not_null_columns:
            print(f"    - {item}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
