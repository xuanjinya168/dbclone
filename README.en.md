# DbClone

[中文](README.md)

Clone selected tables from one database onto another database of the same engine. Copy table structure only, or structure and data.

Supported directions: **MySQL → MySQL** and **ClickHouse → ClickHouse**. The source and target engines must match.

## What it does

1. Enter the host, port, and credentials for the source and target, then test the connection.
2. Choose the databases and tables to clone.
3. Drop each selected table on the target and recreate it from the source `CREATE` statement.
4. Copy structure only, or structure and rows. Rows are written in batches. A job can be paused, resumed, or stopped.

A missing target database is created automatically, using the same name as the source. Default ports are 3306 for MySQL and 8123 for ClickHouse. ClickHouse clones keep the engine, sorting key, date types, and column and table comments.

Parallelism can be 1, 2, 4, or 8 tables. Batch size can be 500, 1000, 2000, or 5000 rows. Only one job runs at a time.

## What it does not do

- It does not copy between MySQL and ClickHouse.
- It is not incremental replication and not two-way sync. Selected target tables are dropped and recreated.
- Job progress lives in the current process. Restarting the server drops the job.
- Stopping a job can leave the table currently being written incomplete.

## Requirements

- Node.js 20 or newer
- Network access to both databases

## Run

```bash
npm install
npm run dev
```

Open http://127.0.0.1:3001 . The dev server listens on `0.0.0.0:3001`, so other machines on the same network can use this machine's IP.

Production:

```bash
npm run build
npm run preview
```

## Saved accounts

Connections can be stored locally in `data/db-accounts.json`, including passwords. That directory is listed in `.gitignore` and is not committed.

## License

[MIT](LICENSE)
