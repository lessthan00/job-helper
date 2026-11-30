#!/usr/bin/env node
'use strict';

const { paths, ensureRuntimeDirs } = require('../src/paths');
const { openDatabase } = require('../src/db');

ensureRuntimeDirs();
const db = openDatabase({ dbPath: paths.dbPath, schemaPath: paths.schemaPath });
const stats = db.stats();
process.stdout.write(
  JSON.stringify(
    {
      ok: true,
      dbPath: paths.dbPath,
      ...stats,
    },
    null,
    2,
  ) + '\n',
);
db.close();
