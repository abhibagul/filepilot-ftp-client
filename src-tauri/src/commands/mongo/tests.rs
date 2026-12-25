use super::files::{at_path, csv_cell, csv_rows, csv_value, set_path};
use super::*;
use mongodb::bson::{doc, oid::ObjectId, Bson};

#[test]
fn passwords_never_shown() {
    assert_eq!(hide_password("mongodb+srv://shop:s3cr:et@cluster0.x1.mongodb.net/shop?retryWrites=true"), "mongodb+srv://shop:…@cluster0.x1.mongodb.net/shop?retryWrites=true");
    assert_eq!(hide_password("mongodb://127.0.0.1:27017/shop"), "mongodb://127.0.0.1:27017/shop");
    let spec = MongoSpec { uri: Some("mongodb://u:pw@h/db".into()), password: Some("x".into()), ..Default::default() };
    let shown = format!("{:?}", spec);
    assert!(!shown.contains("pw@") && !shown.contains("\"x\""), "{}", shown);
}

#[tokio::test]
async fn options_from_a_host_or_an_address_and_through_a_tunnel() {
    let spec = MongoSpec { host: Some("db.example".into()), port: Some(27018), user: Some("app".into()), password: Some("pw".into()), auth_source: Some("shop".into()), tls: Some("on".into()), ..Default::default() };
    let o = client_options(&spec, None).await.unwrap();
    assert_eq!(o.hosts[0].to_string(), "db.example:27018");
    let c = o.credential.unwrap();
    assert_eq!((c.username.as_deref(), c.password.as_deref(), c.source.as_deref()), (Some("app"), Some("pw"), Some("shop")));
    assert!(matches!(o.tls, Some(mongodb::options::Tls::Enabled(_))));

    // A connection string, its password given apart; through SSH: one direct connection to the forwarded port.
    let spec = MongoSpec { uri: Some("mongodb://app@10.0.0.5:27017,10.0.0.6:27017/shop?replicaSet=rs0".into()), password: Some("pw".into()), ..Default::default() };
    assert_eq!(first_host(&spec).await.unwrap(), ("10.0.0.5".to_string(), 27017));
    let o = client_options(&spec, Some(40123)).await.unwrap();
    assert_eq!(o.hosts.len(), 1);
    assert_eq!(o.hosts[0].to_string(), "127.0.0.1:40123");
    assert_eq!(o.direct_connection, Some(true));
    assert_eq!(o.repl_set_name, None);
    assert_eq!(o.default_database.as_deref(), Some("shop"));
    assert_eq!(o.credential.unwrap().password.as_deref(), Some("pw"));

    // Atlas (+srv) only directly; other schemes refused.
    let srv = MongoSpec { uri: Some("mongodb+srv://u@cluster0.example.mongodb.net/".into()), ..Default::default() };
    assert!(client_options(&srv, Some(1)).await.unwrap_err().contains("directly"));
    let http = MongoSpec { uri: Some("https://example.com".into()), ..Default::default() };
    assert!(client_options(&http, None).await.is_err());
    // A password with no user: no credential.
    let o = client_options(&MongoSpec { password: Some("pw".into()), ..Default::default() }, None).await.unwrap();
    assert!(o.credential.is_none());
    assert_eq!(o.hosts[0].to_string(), "127.0.0.1:27017");
}

#[test]
fn read_only_connections_run_only_reading_commands() {
    assert!(command_allowed(&doc! { "collStats": "orders" }, true).is_ok());
    assert!(command_allowed(&doc! { "listIndexes": "orders" }, true).is_ok());
    assert!(command_allowed(&doc! { "createIndexes": "orders", "indexes": [] }, true).is_err());
    assert!(command_allowed(&doc! { "createIndexes": "orders", "indexes": [] }, false).is_ok());
    assert!(command_allowed(&doc! { "dropDatabase": 1 }, true).is_err());
    assert!(command_allowed(&doc! { "aggregate": "orders", "pipeline": [{ "$match": {} }], "cursor": {} }, true).is_ok());
    assert!(command_allowed(&doc! { "aggregate": "orders", "pipeline": [{ "$out": "copy" }], "cursor": {} }, true).is_err());
    assert!(command_allowed(&doc! { "shutdown": 1 }, false).unwrap_err().contains("does not run"));
    assert!(writes(&[doc! { "$match": {} }, doc! { "$merge": { "into": "x" } }]));
}

#[test]
fn extended_json_both_ways_keeps_every_type() {
    let id = ObjectId::parse_str("6768f1c2a91e4b0d3c8e21a3").unwrap();
    let d = doc! { "_id": id, "n": 1i32, "big": 5_000_000_000i64, "x": 1.5f64, "when": mongodb::bson::DateTime::from_millis(1_735_000_000_000) };
    let v = out_doc(d.clone());
    assert_eq!(v["n"], serde_json::json!({ "$numberInt": "1" }));
    assert_eq!(v["big"], serde_json::json!({ "$numberLong": "5000000000" }));
    assert_eq!(v["_id"], serde_json::json!({ "$oid": "6768f1c2a91e4b0d3c8e21a3" }));
    assert_eq!(to_doc(v, "x").unwrap(), d);
    // Relaxed in: plain numbers and dates.
    let r = to_doc(serde_json::json!({ "total": { "$gt": 100 }, "createdAt": { "$gte": { "$date": "2026-01-01T00:00:00Z" } } }), "The filter").unwrap();
    assert!(matches!(r.get_document("createdAt").unwrap().get("$gte"), Some(Bson::DateTime(_))));
    assert!(to_doc(serde_json::json!([1]), "The filter").unwrap_err().contains("must be an object"));
}

#[test]
fn csv_cells_values_and_paths() {
    assert_eq!(csv_cell(Some(&Bson::String("a, \"b\"".into()))), "\"a, \"\"b\"\"\"");
    assert_eq!(csv_cell(Some(&Bson::Int32(3))), "3");
    assert_eq!(csv_cell(None), "");
    assert_eq!(csv_cell(Some(&Bson::ObjectId(ObjectId::parse_str("6768f1c2a91e4b0d3c8e21a3").unwrap()))), "6768f1c2a91e4b0d3c8e21a3");
    assert_eq!(csv_value("42"), Bson::Int32(42));
    assert_eq!(csv_value("5000000000"), Bson::Int64(5_000_000_000));
    assert_eq!(csv_value("2.5"), Bson::Double(2.5));
    assert_eq!(csv_value("true"), Bson::Boolean(true));
    assert_eq!(csv_value("007"), Bson::String("007".into()));
    assert_eq!(csv_value("0.5"), Bson::Double(0.5));
    assert_eq!(csv_value("A-1"), Bson::String("A-1".into()));
    let mut d = mongodb::bson::Document::new();
    set_path(&mut d, "customer.name", Bson::String("Mira".into()));
    set_path(&mut d, "customer.tier", Bson::String("gold".into()));
    assert_eq!(d, doc! { "customer": { "name": "Mira", "tier": "gold" } });
    assert_eq!(at_path(&d, "customer.tier"), Some(&Bson::String("gold".into())));
    assert_eq!(at_path(&d, "customer.none"), None);
    let rows = csv_rows("name;note\r\n\"Kovač, M\";\"said \"\"hi\"\"\nthen\"\r\nB;\r\n");
    assert_eq!(rows, vec![vec!["name".to_string(), "note".into()], vec!["Kovač, M".into(), "said \"hi\"\nthen".into()], vec!["B".into(), "".into()]]);
}

/// Against a real MongoDB (FP_MONGO_URI, e.g. mongodb://user:pw@127.0.0.1:27018/?authSource=admin) with
/// the test data of scratch seed.js in database "shop": every read, write and file operation.
#[tokio::test]
async fn live_against_a_real_mongodb() {
    let Ok(uri) = std::env::var("FP_MONGO_URI") else { return };
    let spec = MongoSpec { uri: Some(uri), ..Default::default() };
    let client = Client::with_options(client_options(&spec, None).await.unwrap()).unwrap();
    let put = |handle: &str, read_only: bool| {
        let open = Open { owner: "t".into(), client: client.clone(), read_only, default_db: None, stop: AtomicBool::new(false), tunnel: std::sync::Mutex::new(None) };
        opened().lock().unwrap().insert(handle.into(), Arc::new(open));
    };
    put("h", false);
    put("ro", true);
    let s = |x: &str| x.to_string();
    let noop = |_: u64, _: Option<u64>, _: String| {};

    // Reading: databases, collections (the view too), a filtered, sorted page with every type kept.
    let dbs = mongo_databases(s("t"), s("h")).await.unwrap();
    assert!(dbs.iter().any(|d| d["name"] == "shop"));
    let colls = mongo_collections(s("t"), s("h"), s("shop")).await.unwrap();
    assert!(colls.iter().any(|c| c["name"] == "order_totals" && c["type"] == "view"));
    let page = mongo_find(s("t"), s("h"), s("shop"), s("orders"), Some(json!({ "status": "paid", "total": { "$gt": 100 } })), Some(FindOptions { sort: Some(json!({ "createdAt": -1 })), limit: Some(5), ..Default::default() })).await.unwrap();
    assert_eq!(page.len(), 5);
    assert!(page[0]["_id"]["$oid"].is_string());
    assert!(page[0]["createdAt"]["$date"].is_object());
    assert!(page[0]["big"]["$numberLong"].is_string());
    assert!(page[0]["items"][0]["price"]["$numberDecimal"].is_string());
    assert!(page[0]["createdAt"]["$date"]["$numberLong"].as_str().unwrap() >= page[1]["createdAt"]["$date"]["$numberLong"].as_str().unwrap());
    assert_eq!(mongo_count(s("t"), s("h"), s("shop"), s("orders"), None, Some(true), None).await.unwrap(), 240);
    assert_eq!(mongo_count(s("t"), s("h"), s("shop"), s("orders"), Some(json!({ "status": "pending" })), None, None).await.unwrap(), 48);
    let groups = mongo_aggregate(s("t"), s("h"), s("shop"), Some(s("orders")), vec![json!({ "$group": { "_id": "$status", "n": { "$sum": 1 } } }), json!({ "$sort": { "_id": 1 } })], None).await.unwrap();
    assert_eq!(groups.len(), 3);
    let ix = mongo_command(s("t"), s("h"), s("shop"), json!({ "listIndexes": "orders" })).await.unwrap();
    assert_eq!(ix["cursor"]["firstBatch"].as_array().unwrap().len(), 4);

    // Read only: reading works, writing and $out never.
    assert!(mongo_find(s("t"), s("ro"), s("shop"), s("orders"), None, None).await.is_ok());
    assert!(mongo_write(s("t"), s("ro"), s("shop"), s("orders"), s("deleteMany"), json!({ "filter": {} })).await.unwrap_err().contains("read only"));
    assert!(mongo_aggregate(s("t"), s("ro"), s("shop"), Some(s("orders")), vec![json!({ "$out": "x" })], None).await.is_err());
    assert!(mongo_command(s("t"), s("ro"), s("shop"), json!({ "drop": "orders" })).await.is_err());

    // Writing: the edit of a document only when it is still as it was read (its old value in the filter).
    let first = mongo_find(s("t"), s("h"), s("shop"), s("orders"), Some(json!({ "orderNo": "A-10000" })), None).await.unwrap().remove(0);
    let id = first["_id"].clone();
    let r = mongo_write(s("t"), s("h"), s("shop"), s("orders"), s("updateOne"), json!({ "filter": { "_id": id, "status": "paid" }, "update": { "$set": { "status": "refunded", "refundedAt": { "$date": "2026-12-25T09:14:00Z" } } } })).await.unwrap();
    assert_eq!(r["matched"], 1);
    let again = mongo_write(s("t"), s("h"), s("shop"), s("orders"), s("updateOne"), json!({ "filter": { "_id": id, "status": "paid" }, "update": { "$set": { "status": "pending" } } })).await.unwrap();
    assert_eq!(again["matched"], 0, "changed since: nothing written");
    // The validator refuses a bad status.
    assert!(mongo_write(s("t"), s("h"), s("shop"), s("orders"), s("insertOne"), json!({ "document": { "orderNo": "X-1", "status": "lost" } })).await.unwrap_err().to_lowercase().contains("validation"));
    assert!(mongo_write(s("t"), s("h"), s("shop"), s("orders"), s("updateOne"), json!({ "filter": {}, "update": { "status": "x" } })).await.unwrap_err().contains("operators"));

    // Files: a backup of the database, then a partial one of one document; changes put back by restoring.
    let dir = std::env::temp_dir().join(format!("fp-mongo-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let p = |n: &str| dir.join(n).to_string_lossy().to_string();
    let o = get("t", "h").unwrap();
    let whole = files::backup(&noop, &o, "shop", None, None, &p("shop.mongo.gz")).await.unwrap();
    assert_eq!((whole.collections, whole.views, whole.documents), (3, 1, 249));
    assert_eq!(whole.indexes, 4, "orders' 3 and the TTL one of sessions");
    let one = files::backup(&noop, &o, "shop", Some(vec![s("orders")]), Some(json!({ "orderNo": "A-10000" })), &p("one.mongo.gz")).await.unwrap();
    assert_eq!(one.documents, 1);
    mongo_write(s("t"), s("h"), s("shop"), s("orders"), s("updateOne"), json!({ "filter": { "orderNo": "A-10000" }, "update": { "$set": { "status": "pending" } } })).await.unwrap();
    files::restore(&noop, &o, "shop", &p("one.mongo.gz")).await.unwrap();
    let back = mongo_find(s("t"), s("h"), s("shop"), s("orders"), Some(json!({ "orderNo": "A-10000" })), None).await.unwrap().remove(0);
    assert_eq!(back["status"], "refunded", "the partial backup put that document back as it was");
    assert_eq!(mongo_count(s("t"), s("h"), s("shop"), s("orders"), None, None, None).await.unwrap(), 240, "and left the others");
    // The whole one: the collections made again, with their indexes, validator, TTL and the view.
    mongo_command(s("t"), s("h"), s("shop"), json!({ "drop": "orders" })).await.unwrap();
    let r = files::restore(&noop, &o, "shop", &p("shop.mongo.gz")).await.unwrap();
    assert_eq!((r.documents, r.indexes), (249, 4), "{:?}", r.notes);
    assert!(r.notes.is_empty(), "{:?}", r.notes);
    assert_eq!(mongo_count(s("t"), s("h"), s("shop"), s("orders"), None, None, None).await.unwrap(), 240);
    let colls = mongo_collections(s("t"), s("h"), s("shop")).await.unwrap();
    let orders = colls.iter().find(|c| c["name"] == "orders").unwrap();
    assert!(orders["options"]["validator"]["$jsonSchema"].is_object());
    assert!(colls.iter().any(|c| c["name"] == "order_totals" && c["type"] == "view"));
    let ttl = mongo_command(s("t"), s("h"), s("shop"), json!({ "listIndexes": "sessions" })).await.unwrap();
    assert!(ttl["cursor"]["firstBatch"].as_array().unwrap().iter().any(|i| i["expireAfterSeconds"].is_object() || i["expireAfterSeconds"].is_number()));
    let decimal = mongo_find(s("t"), s("h"), s("shop"), s("orders"), Some(json!({ "orderNo": "A-10001" })), None).await.unwrap().remove(0);
    assert_eq!(decimal["items"][0]["price"]["$numberDecimal"], "9.99", "types survive a backup and restore");
    assert_eq!(decimal["total"]["$numberDouble"], "21.4");

    // Export and import: JSON, JSON lines, CSV; the restored types where JSON can carry them.
    for (format, file) in [("json", "o.json"), ("jsonl", "o.jsonl.gz"), ("csv", "o.csv")] {
        let n = files::export(&noop, &o, "shop", "orders", files::ExportOptions { filter: Some(json!({ "status": "pending" })), ..Default::default() }, format, &p(file)).await.unwrap();
        assert_eq!(n, 48, "{}", format);
        let into = format!("imported_{}", format);
        let r = files::import(&noop, &o, "shop", &into, &p(file), files::ImportOptions::default()).await.unwrap();
        assert_eq!((r.documents, r.failed), (48, 0), "{} {:?}", format, r.errors);
    }
    let csv = std::fs::read_to_string(p("o.csv")).unwrap();
    assert!(csv.starts_with("_id,orderNo,status,total,currency,customer.name,customer.email,"), "{}", &csv[..120]);
    let from_csv = mongo_find(s("t"), s("h"), s("shop"), s("imported_csv"), Some(json!({ "orderNo": "A-10003" })), None).await.unwrap().remove(0);
    assert_eq!(from_csv["customer"]["name"], "Lena Fischer", "dotted columns make the nested document again");
    // Again with upsert: the same _id replaced, nothing doubled.
    let r = files::import(&noop, &o, "shop", "imported_json", &p("o.json"), files::ImportOptions { mode: Some(s("upsert")), ..Default::default() }).await.unwrap();
    assert_eq!(r.documents, 48);
    assert_eq!(mongo_count(s("t"), s("h"), s("shop"), s("imported_json"), None, None, None).await.unwrap(), 48);

    // A copy into another database, made again there.
    let c = files::copy(&noop, &o, &o, "shop", "shop_copy", Some(vec![s("orders"), s("customers")])).await.unwrap();
    assert_eq!((c.collections, c.documents), (2, 248));
    assert_eq!(mongo_count(s("t"), s("h"), s("shop_copy"), s("orders"), None, None, None).await.unwrap(), 240);

    // Stop ends a running backup.
    o.stop.store(true, Ordering::Relaxed);
    assert_eq!(files::backup(&noop, &o, "shop", None, None, &p("stopped.mongo.gz")).await.unwrap_err(), "Stopped");
    o.stop.store(false, Ordering::Relaxed);

    for db in ["shop_copy"] {
        client.database(db).drop().await.unwrap();
    }
    for c in ["imported_json", "imported_jsonl", "imported_csv"] {
        client.database("shop").collection::<Document>(c).drop().await.unwrap();
    }
    // The order refunded above, as the test data has it: the test runs again on the same data.
    client
        .database("shop")
        .collection::<Document>("orders")
        .update_one(doc! { "orderNo": "A-10000" }, doc! { "$set": { "status": "paid" }, "$unset": { "refundedAt": "" } })
        .await
        .unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}
