import sqlite3
from contextlib import closing
from pathlib import Path

from sqlalchemy import create_engine

from apps.manage_api.models import Base
from apps.manage_api.schema_upgrade import upgrade_schema
from scripts.manage_schema_check import check_schema, main


def _create_full_db(path: Path) -> None:
    engine = create_engine(f"sqlite:///{path.as_posix()}")
    try:
        Base.metadata.create_all(engine)
    finally:
        engine.dispose()


def test_missing_db_file_passes_and_is_not_created(tmp_path):
    db_path = tmp_path / "chua-co.db"
    report = check_schema(db_path)
    assert report.ok
    assert not report.db_exists
    assert not db_path.exists()

    assert main(["--db", str(db_path)]) == 0
    assert not db_path.exists()


def test_matching_db_passes(tmp_path):
    db_path = tmp_path / "manage.db"
    _create_full_db(db_path)

    report = check_schema(db_path)
    assert report.ok
    assert report.db_exists
    assert report.missing_columns == ()
    assert report.extra_not_null_columns == ()
    assert main(["--db", str(db_path)]) == 0


def test_new_table_in_model_not_yet_in_db_is_allowed(tmp_path):
    db_path = tmp_path / "partial.db"
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute(
            """
            CREATE TABLE venues (
                id INTEGER PRIMARY KEY,
                name VARCHAR(120) NOT NULL,
                slug VARCHAR(60) NOT NULL,
                status VARCHAR(12) NOT NULL,
                created_at DATETIME NOT NULL
            )
            """
        )
        conn.commit()

    report = check_schema(db_path)
    assert report.ok
    assert main(["--db", str(db_path)]) == 0


def test_missing_model_column_fails_and_lists_table_dot_column(tmp_path, capsys):
    db_path = tmp_path / "missing-col.db"
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute(
            """
            CREATE TABLE venues (
                id INTEGER PRIMARY KEY,
                name VARCHAR(120) NOT NULL,
                slug VARCHAR(60) NOT NULL
            )
            """
        )
        conn.commit()

    report = check_schema(db_path)
    assert not report.ok
    assert report.missing_columns == ("venues.created_at", "venues.status")
    assert report.extra_not_null_columns == ()

    code = main(["--db", str(db_path)])
    err = capsys.readouterr().err
    assert code == 1
    assert "venues.status" in err
    assert "venues.created_at" in err


def test_extra_not_null_column_without_default_fails(tmp_path, capsys):
    db_path = tmp_path / "extra-notnull.db"
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute(
            """
            CREATE TABLE venues (
                id INTEGER PRIMARY KEY,
                name VARCHAR(120) NOT NULL,
                slug VARCHAR(60) NOT NULL,
                status VARCHAR(12) NOT NULL,
                created_at DATETIME NOT NULL,
                legacy_required TEXT NOT NULL
            )
            """
        )
        conn.commit()

    report = check_schema(db_path)
    assert not report.ok
    assert report.missing_columns == ()
    assert report.extra_not_null_columns == ("venues.legacy_required",)

    code = main(["--db", str(db_path)])
    err = capsys.readouterr().err
    assert code == 1
    assert "venues.legacy_required" in err


def test_extra_nullable_or_defaulted_columns_are_allowed(tmp_path):
    db_path = tmp_path / "extra-safe.db"
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute(
            """
            CREATE TABLE venues (
                id INTEGER PRIMARY KEY,
                name VARCHAR(120) NOT NULL,
                slug VARCHAR(60) NOT NULL,
                status VARCHAR(12) NOT NULL,
                created_at DATETIME NOT NULL,
                legacy_nullable TEXT,
                legacy_defaulted INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        conn.commit()

    report = check_schema(db_path)
    assert report.ok


def test_db_file_is_never_modified(tmp_path):
    db_path = tmp_path / "readonly-check.db"
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute(
            """
            CREATE TABLE venues (
                id INTEGER PRIMARY KEY,
                name VARCHAR(120) NOT NULL,
                slug VARCHAR(60) NOT NULL
            )
            """
        )
        conn.commit()

    before_bytes = db_path.read_bytes()
    before_stat = db_path.stat()
    before_files = sorted(p.name for p in tmp_path.iterdir())

    report = check_schema(db_path)
    assert not report.ok
    assert main(["--db", str(db_path)]) == 1

    assert db_path.read_bytes() == before_bytes
    assert db_path.stat().st_size == before_stat.st_size
    assert db_path.stat().st_mtime_ns == before_stat.st_mtime_ns
    assert sorted(p.name for p in tmp_path.iterdir()) == before_files


def test_cli_uses_manage_database_url_by_default(tmp_path, monkeypatch):
    db_path = tmp_path / "env-manage.db"
    _create_full_db(db_path)
    monkeypatch.setenv("MANAGE_DATABASE_URL", f"sqlite:///{db_path.as_posix()}")

    assert main([]) == 0


def test_added_columns_from_schema_upgrade_pass_and_upgrade_cleanly(tmp_path, capsys):
    db_path = tmp_path / "pre-pr40.db"
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute(
            """
            CREATE TABLE play_sessions (
                id VARCHAR(36) PRIMARY KEY,
                venue_id INTEGER NOT NULL,
                table_id INTEGER NOT NULL,
                customer_id INTEGER,
                started_at DATETIME NOT NULL,
                ended_at DATETIME,
                status VARCHAR(10) NOT NULL,
                rate_snapshot INTEGER NOT NULL,
                total_amount INTEGER,
                table_amount INTEGER,
                items_amount INTEGER,
                billable_minutes INTEGER,
                opened_by INTEGER NOT NULL,
                closed_by INTEGER,
                void_reason VARCHAR(200),
                booking_id VARCHAR(36),
                deposit_applied INTEGER,
                voucher_id INTEGER,
                voucher_discount INTEGER
            )
            """
        )
        conn.execute(
            """
            INSERT INTO play_sessions (
                id, venue_id, table_id, started_at, status, rate_snapshot, opened_by
            ) VALUES ('s-legacy', 1, 1, '2026-12-10 10:00:00', 'PAID', 60000, 1)
            """
        )
        conn.commit()

    before_bytes = db_path.read_bytes()
    before_stat = db_path.stat()

    report = check_schema(db_path)
    assert report.ok
    assert report.missing_columns == ()
    assert report.upgradable_columns == ("play_sessions.prepaid_amount",)

    code = main(["--db", str(db_path)])
    out = capsys.readouterr().out
    assert code == 0
    assert "play_sessions.prepaid_amount" in out
    assert db_path.read_bytes() == before_bytes
    assert db_path.stat().st_mtime_ns == before_stat.st_mtime_ns

    engine = create_engine(f"sqlite:///{db_path.as_posix()}")
    try:
        upgrade_schema(engine)
    finally:
        engine.dispose()

    with closing(sqlite3.connect(db_path)) as conn:
        row = conn.execute("SELECT id, prepaid_amount FROM play_sessions WHERE id = 's-legacy'").fetchone()
        assert row == ("s-legacy", 0)

    after_report = check_schema(db_path)
    assert after_report.ok
    assert after_report.upgradable_columns == ()


def test_missing_unregistered_column_still_fails_alongside_upgradable(tmp_path):
    db_path = tmp_path / "missing-unregistered.db"
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute(
            """
            CREATE TABLE play_sessions (
                id VARCHAR(36) PRIMARY KEY,
                venue_id INTEGER NOT NULL,
                table_id INTEGER NOT NULL,
                customer_id INTEGER,
                started_at DATETIME NOT NULL,
                ended_at DATETIME,
                status VARCHAR(10) NOT NULL,
                rate_snapshot INTEGER NOT NULL,
                total_amount INTEGER,
                table_amount INTEGER,
                items_amount INTEGER,
                billable_minutes INTEGER,
                opened_by INTEGER NOT NULL,
                closed_by INTEGER,
                booking_id VARCHAR(36),
                deposit_applied INTEGER,
                voucher_id INTEGER,
                voucher_discount INTEGER
            )
            """
        )
        conn.commit()

    report = check_schema(db_path)
    assert not report.ok
    assert report.missing_columns == ("play_sessions.void_reason",)
    assert report.upgradable_columns == ("play_sessions.prepaid_amount",)
    assert main(["--db", str(db_path)]) == 1


def test_old_menu_gets_tax_group_columns_and_keeps_its_rows(tmp_path):
    db_path = tmp_path / "pre-tax.db"
    _create_full_db(db_path)
    with closing(sqlite3.connect(db_path)) as conn:
        conn.execute("ALTER TABLE products DROP COLUMN tax_group")
        conn.execute("ALTER TABLE session_items DROP COLUMN tax_group_snapshot")
        conn.execute("INSERT INTO products (id, venue_id, name, price, status, created_at) "
                     "VALUES (7, 1, 'Nước', 10000, 'ACTIVE', '2026-12-10 10:00:00')")
        conn.commit()

    report = check_schema(db_path)
    assert report.ok
    assert report.upgradable_columns == ("products.tax_group", "session_items.tax_group_snapshot")

    engine = create_engine(f"sqlite:///{db_path.as_posix()}")
    try:
        upgrade_schema(engine)
        upgrade_schema(engine)
    finally:
        engine.dispose()
    with closing(sqlite3.connect(db_path)) as conn:
        assert conn.execute("SELECT id, name, price, tax_group FROM products").fetchall() == [(7, "Nước", 10000, None)]
    assert check_schema(db_path).upgradable_columns == ()
