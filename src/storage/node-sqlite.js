/**
 * Node/SQLite 存储适配器装配。
 *
 * 单独成文件并在运行时动态加载 sqlite.js，避免统一存储工厂被 Edge 打包器
 * 静态追踪到 node:sqlite / node:fs / node:path。
 */
export async function createNodeSqliteHandle({ path }) {
  let sqlite;
  try {
    sqlite = await import('./sqlite.js');
  } catch (error) {
    if (
      error?.code === 'ERR_UNKNOWN_BUILTIN_MODULE' ||
      /node:sqlite/.test(String(error?.message || ''))
    ) {
      throw new Error(
        '当前 Node 不支持 node:sqlite。需要 Node.js >= 22.5，' +
        '并使用 `node --no-warnings --experimental-sqlite server.mjs` 或 `npm start` 启动。'
      );
    }
    throw error;
  }

  const store = sqlite.openSqliteStore({ path });

  return {
    driver: 'sqlite',
    binding: store.binding,
    sqliteStore: store,
    blobFactory: (kv) => new sqlite.SqliteBlobStorage(store, kv),
    close: () => store.close?.(),
  };
}
