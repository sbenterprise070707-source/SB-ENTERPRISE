var STORAGE_KEYS = [
  "inventory_items",
  "inventory_customers",
  "inventory_suppliers",
  "inventory_purchases",
  "inventory_sales",
  "inventory_customer_returns",
  "inventory_customer_payments",
  "inventory_supplier_payments",
  "inventory_expenses",
  "inventory_customer_ledger",
  "inventory_supplier_ledger",
  "inventory_stock_movements"
];

function doGet(e) {
  var action = e && e.parameter && e.parameter.action ? e.parameter.action : "readAll";
  if (action === "ping") {
    return jsonResponse({ ok: true, message: "Sheet database is connected." });
  }
  return jsonResponse({ ok: true, data: readAllTables() });
}

function doPost(e) {
  try {
    var payload = JSON.parse(e.postData.contents || "{}");
    if (payload.action === "writeAll") {
      writeAllTables(payload.data || {});
      return jsonResponse({ ok: true, message: "Saved to Google Sheet." });
    }
    return jsonResponse({ ok: false, error: "Unknown action." });
  } catch (error) {
    return jsonResponse({ ok: false, error: error.message });
  }
}

function readAllTables() {
  var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  var data = {};
  STORAGE_KEYS.forEach(function (key) {
    data[key] = readTable(spreadsheet, key);
  });
  return data;
}

function writeAllTables(data) {
  var spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  STORAGE_KEYS.forEach(function (key) {
    writeTable(spreadsheet, key, Array.isArray(data[key]) ? data[key] : []);
  });
}

function readTable(spreadsheet, sheetName) {
  var sheet = spreadsheet.getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() < 2 || sheet.getLastColumn() < 1) {
    return [];
  }
  var values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
  var headers = values.shift().map(function (header) {
    return String(header || "").trim();
  });
  return values.map(function (row) {
    var object = {};
    headers.forEach(function (header, index) {
      if (header) {
        object[header] = row[index];
      }
    });
    return object;
  }).filter(function (object) {
    return Object.keys(object).some(function (key) {
      return object[key] !== "" && object[key] !== null;
    });
  });
}

function writeTable(spreadsheet, sheetName, rows) {
  var sheet = spreadsheet.getSheetByName(sheetName) || spreadsheet.insertSheet(sheetName);
  sheet.clearContents();
  if (!rows.length) {
    sheet.getRange(1, 1).setValue("id");
    return;
  }
  var headers = collectHeaders(rows);
  var values = [headers].concat(rows.map(function (row) {
    return headers.map(function (header) {
      return row[header] === undefined || row[header] === null ? "" : row[header];
    });
  }));
  sheet.getRange(1, 1, values.length, headers.length).setValues(values);
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, headers.length);
}

function collectHeaders(rows) {
  var headers = [];
  rows.forEach(function (row) {
    Object.keys(row).forEach(function (key) {
      if (headers.indexOf(key) === -1) {
        headers.push(key);
      }
    });
  });
  return headers.length ? headers : ["id"];
}

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
