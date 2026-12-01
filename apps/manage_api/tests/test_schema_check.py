import sqlite3
from contextlib import closing
from pathlib import Path

from sqlalchemy import create_engine

from apps.manage_api.models import Base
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
