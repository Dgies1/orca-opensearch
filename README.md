# OpenSearch for Orca

Browse and change your [OpenSearch](https://opensearch.org) indexes from
[Orca](https://www.onorca.dev), in the sidebar or in a window of its own.

![An index's documents in a table, with values suggested for a search being typed](assets/search.png)

[Fields and their values](assets/fields.png) · [Console](assets/console.png) · Screenshots use invented data.

This is an independent project. It is not made or endorsed by OpenSearch or Orca.

## What it does

- **Indexes.** Search, sort and create them. Open, close, refresh, flush, expunge deleted documents, delete.
- **Search line.** Type words or conditions, such as `author: Asimov year >= 1990 (tag: robots or tag: space) not open: true`.
  It completes fields and values from the index, and results follow as you type. **How to search** lists the rest.
- **Fields.** Open a field to see its commonest values in the current results, and choose one to search for it or leave it out.
- **Documents.** Use the search line or a JSON query; sort, page and choose columns. Add, edit and delete.
- **Mappings and settings.** Read them, add fields, change settings.
- **Copy to a new index.** Create an index with a changed mapping, fill it, then move an alias to it in one step.
- **Console.** Requests written as in Dashboards' Dev Tools, including `"""` strings and bulk bodies.
- **Suggestions while you type** in the Console and JSON editors: endpoints, indexes, query keywords, fields and values.
- **Templates.** Index and component templates, ingest and search pipelines, and lifecycle (ISM) policies.
- **Snapshots.** Take, restore under new names, and delete.
- **Cluster.** Health, nodes and running copies or bulk changes, which you can cancel.

Saves are refused when a document changed since you opened it. Deleting an index asks for its name,
and the Console asks before requests that delete or bulk-change data.

## Install

You need Orca 1.4.291 or later. In Orca, open Settings → Plugins and search the community plugins
for **OpenSearch for Orca**, or run:

```sh
orca plugin install Dgies1/orca-opensearch
```

Orca lists what the plugin can access and asks you to approve it; the command prints itself again with
an approval code to run. Then open **OpenSearch** in the right sidebar.

To update later, run `orca plugin update dgies1.opensearch`.

## Connect

Enter the address of OpenSearch itself (often port 9200), not of Dashboards, with a username and
password if it needs them. You can save several clusters and switch at the top of the panel.

**Read-only** makes the plugin refuse every request that is not a known read, the Console's included.
It is a guard against slips; for a hard limit use an OpenSearch user without write permission.

## Access and data

The plugin runs its own code with your user account's access, as every Orca plugin with a worker
does. It uses that to:

- **Call the clusters you add**, and no other server. It has no analytics.
- **Store connections** in Orca's encrypted secrets. The panel never reads a password back.
- **Store the Console's text** in the plugin's own storage, unencrypted. Keep secrets out of it.
- **Open the separate window**, which adds a small folder workspace named OpenSearch, kept in
  `~/.local/share/orca-opensearch`. Reading your workspace list tells it whether that exists.

## Limits

- No visualizations, dashboards, alerting or anomaly detection. Security users and roles, stored
  scripts and ML models have no screens, but the Console reaches them.
- In the search line, conditions on a nested field that must all match are about the same nested item. Dates are read
  as UTC. It is not Lucene or KQL syntax; use JSON for what it lacks.
- Value suggestions look at the first 100,000 documents of each shard, for up to a second.
- Answers over about 900 KB are cut, and documents that large cannot be edited here.
- Basic sign-in or none; no AWS request signing or single sign-on.
- Tested with OpenSearch 2.11 on Linux.

## Develop

`src/worker.ts` holds the connections, `src/opensearch.ts` sends the requests, `panel/` draws the
panel, and `src/protocol.ts` types what passes between them. There is no build step; only the bundled CodeMirror
needs one, when you update it.

```sh
orca plugin dev watch .    # load into Orca and reload on save
orca plugin test .
orca plugin validate .
npx -p typescript tsc -p .

# Update CodeMirror: run in an empty folder with the packages in LICENSE-codemirror.txt and esbuild installed,
# and a copy of panel/vendor/codemirror.entry.js.
npx esbuild codemirror.entry.js --bundle --format=esm --target=es2022 --outfile=codemirror.js
```

## License

[MIT](LICENSE). The bundled copies of [Preact](panel/vendor/LICENSE-preact.txt) (MIT),
[CodeMirror](panel/vendor/LICENSE-codemirror.txt) (MIT) and [htm](panel/vendor/LICENSE-htm.txt) (Apache 2.0) keep their own licenses.
