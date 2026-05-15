(function () {
  "use strict";

  var LOW_STOCK_LIMIT = 5;
  var DEFAULT_ITEM_CATEGORY = "Uncategorised";
  var AUTH_USERNAME = "ARIAN";
  var AUTH_PASSWORD = "7086579402";
  var DEFAULT_SHEET_SYNC_URL = "https://script.google.com/macros/s/AKfycbyAZ3Vgn-SgM18zzbWNZH3PXPxQQKs15zqE-BVAeHSbr_PqwnPxc7CjYk8DtKh2jDOjFA/exec";
  var SHEET_SYNC_URL_KEY = "inventory_sheet_sync_url";
  var SHEET_SYNC_AUTO_KEY = "inventory_sheet_sync_auto";
  var PAYMENT_MODES = ["Cash", "Online", "Bank", "UPI", "Credit"];
  var EXPENSE_CATEGORIES = [
    "Labour",
    "Transport",
    "Rent",
    "Electricity",
    "Staff salary",
    "Packaging",
    "Repair",
    "Miscellaneous"
  ];

  var STORAGE_KEYS = {
    items: "inventory_items",
    customers: "inventory_customers",
    suppliers: "inventory_suppliers",
    purchases: "inventory_purchases",
    sales: "inventory_sales",
    customerReturns: "inventory_customer_returns",
    customerPayments: "inventory_customer_payments",
    supplierPayments: "inventory_supplier_payments",
    expenses: "inventory_expenses",
    customerLedger: "inventory_customer_ledger",
    supplierLedger: "inventory_supplier_ledger",
    stockMovements: "inventory_stock_movements"
  };

  var VIEW_TITLES = {
    dashboard: "Dashboard",
    items: "Item Master",
    customers: "Customer / Party Master",
    suppliers: "Supplier / Wholesaler Master",
    purchases: "Purchase Module",
    sales: "Sales / Stock Update",
    returns: "Sales Returns",
    payments: "Payment Module",
    expenses: "Daily Expenses",
    ledgers: "Ledger System",
    reports: "Reports",
    backup: "Backup System"
  };

  var db = {};
  var currentView = "dashboard";
  var lastReport = null;
  var suppressSheetSync = false;
  var sheetSyncTimer = null;
  var appStarted = false;
  var authenticated = false;
  var dashboardPreview = false;

  var moneyFormatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  });

  document.addEventListener("DOMContentLoaded", boot);

  function boot() {
    setupAuthGate();
  }

  function init() {
    if (appStarted) {
      return;
    }
    appStarted = true;
    loadDatabase();
    recalculateDerivedData();
    bindStaticEvents();
    loadSheetSyncSettings();
    renderAll();
    updateSavedStatus("Ready");
  }

  function setupAuthGate() {
    var loginForm = document.getElementById("loginForm");
    var loginError = document.getElementById("loginError");
    var guestDashboardBtn = document.getElementById("guestDashboardBtn");
    if (isAuthenticated()) {
      unlockApp();
      init();
      return;
    }
    lockApp();
    if (!loginForm) {
      return;
    }
    loginForm.addEventListener("submit", function (event) {
      event.preventDefault();
      var username = String(loginForm.elements.username.value || "").trim().toUpperCase();
      var password = String(loginForm.elements.password.value || "");
      if (username === AUTH_USERNAME && password === AUTH_PASSWORD) {
        setAuthenticated(true);
        setDashboardPreview(false);
        unlockApp();
        init();
        switchView("dashboard");
        return;
      }
      if (loginError) {
        loginError.textContent = "Invalid username or password.";
      }
      loginForm.elements.password.value = "";
      loginForm.elements.password.focus();
    });
    if (guestDashboardBtn) {
      guestDashboardBtn.addEventListener("click", function () {
        setAuthenticated(false);
        setDashboardPreview(true);
        unlockApp();
        init();
        switchView("dashboard");
      });
    }
  }

  function lockApp() {
    document.body.classList.add("auth-locked");
    document.body.classList.remove("auth-unlocked");
    document.body.classList.remove("guest-dashboard");
    var loginUsername = document.getElementById("loginUsername");
    if (loginUsername) {
      loginUsername.focus();
    }
  }

  function unlockApp() {
    document.body.classList.remove("auth-locked");
    document.body.classList.add("auth-unlocked");
    document.body.classList.toggle("guest-dashboard", isDashboardPreview());
    updateAccessMode();
  }

  function isAuthenticated() {
    return authenticated;
  }

  function setAuthenticated(value) {
    authenticated = Boolean(value);
  }

  function isDashboardPreview() {
    return dashboardPreview && !authenticated;
  }

  function setDashboardPreview(value) {
    dashboardPreview = Boolean(value);
  }

  function updateAccessMode() {
    var logoutBtn = document.getElementById("logoutBtn");
    if (logoutBtn) {
      logoutBtn.textContent = isDashboardPreview() ? "Login" : "Logout";
    }
    if (isDashboardPreview()) {
      updateSavedStatus("Dashboard preview");
    }
  }

  function logout() {
    setAuthenticated(false);
    setDashboardPreview(false);
    window.location.reload();
  }

  function loadDatabase() {
    Object.keys(STORAGE_KEYS).forEach(function (key) {
      db[key] = loadArray(STORAGE_KEYS[key]);
    });
  }

  function loadArray(key) {
    try {
      var raw = localStorage.getItem(key);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      console.warn("Unable to load", key, error);
      return [];
    }
  }

  function persistDatabase() {
    Object.keys(STORAGE_KEYS).forEach(function (key) {
      localStorage.setItem(STORAGE_KEYS[key], JSON.stringify(db[key] || []));
    });
    updateSavedStatus("Saved " + new Date().toLocaleTimeString());
    queueSheetAutoSync();
  }

  function recalculateAndSave() {
    recalculateDerivedData();
    persistDatabase();
    renderAll();
  }

  function recalculateDerivedData() {
    var itemMap = mapById(db.items);
    var customerMap = mapById(db.customers);
    var supplierMap = mapById(db.suppliers);

    db.items.forEach(function (item) {
      normalizeItemMasterRecord(item);
      item.openingQty = toNumber(item.openingQty);
      item.currentQty = item.openingQty;
      item.purchaseRate = toNumber(item.purchaseRate);
      item.sellingRate = toNumber(item.sellingRate);
      item.labourCharge = toNumber(item.labourCharge);
    });

    db.customers.forEach(function (customer) {
      customer.openingBalance = toNumber(customer.openingBalance);
      customer.currentBalance = 0;
    });

    db.suppliers.forEach(function (supplier) {
      supplier.openingBalance = toNumber(supplier.openingBalance);
      supplier.currentBalance = 0;
    });

    db.sales.forEach(normalizeSalePayment);
    db.customerReturns.forEach(normalizeReturnRefund);

    rebuildStockMovements(itemMap);
    rebuildCustomerLedger(customerMap);
    rebuildSupplierLedger(supplierMap);
  }

  function rebuildStockMovements(itemMap) {
    var events = [];

    db.purchases.forEach(function (purchase) {
      events.push({
        date: purchase.date,
        createdAt: purchase.createdAt,
        type: "Purchase",
        refId: purchase.id,
        itemId: purchase.itemId,
        itemName: purchase.itemName,
        partyType: "Supplier",
        partyName: purchase.supplierName,
        quantityIn: toNumber(purchase.quantity),
        quantityOut: 0,
        rate: toNumber(purchase.rate),
        remarks: purchase.remarks || ""
      });
    });

    db.sales.forEach(function (sale) {
      events.push({
        date: sale.date,
        createdAt: sale.createdAt,
        type: "Sale",
        refId: sale.id,
        itemId: sale.itemId,
        itemName: sale.itemName,
        partyType: "Customer",
        partyName: sale.customerName,
        quantityIn: 0,
        quantityOut: toNumber(sale.quantity),
        rate: toNumber(sale.sellingRate),
        remarks: sale.remarks || ""
      });
    });

    db.customerReturns.forEach(function (customerReturn) {
      events.push({
        date: customerReturn.date,
        createdAt: customerReturn.createdAt,
        type: "Return",
        refId: customerReturn.id,
        itemId: customerReturn.itemId,
        itemName: customerReturn.itemName,
        partyType: "Customer",
        partyName: customerReturn.customerName,
        quantityIn: toNumber(customerReturn.quantity),
        quantityOut: 0,
        rate: toNumber(customerReturn.rate),
        remarks: customerReturn.remarks || ""
      });
    });

    events.sort(compareEvents);
    db.stockMovements = [];

    events.forEach(function (event, index) {
      var item = itemMap[event.itemId];
      var balance = "";
      if (item) {
        item.currentQty += event.quantityIn - event.quantityOut;
        balance = item.currentQty;
      }

      db.stockMovements.push({
        id: "SM-" + pad(index + 1),
        date: event.date || today(),
        type: event.type,
        refId: event.refId,
        itemId: event.itemId,
        itemName: event.itemName,
        partyType: event.partyType,
        partyName: event.partyName,
        quantityIn: event.quantityIn,
        quantityOut: event.quantityOut,
        balanceAfter: balance,
        rate: event.rate,
        remarks: event.remarks,
        createdAt: event.createdAt || new Date().toISOString()
      });
    });
  }

  function rebuildCustomerLedger(customerMap) {
    var eventsByCustomer = {};

    db.customers.forEach(function (customer) {
      if (toNumber(customer.openingBalance) !== 0) {
        pushLedgerEvent(eventsByCustomer, customer.id, {
          date: customer.createdAtDate || today(),
          type: "Adjustment",
          billNumber: "Opening",
          debit: Math.max(toNumber(customer.openingBalance), 0),
          credit: Math.max(-toNumber(customer.openingBalance), 0),
          itemName: "",
          brand: "",
          size: "",
          category: "",
          quantity: "",
          cashAmount: 0,
          bankAmount: 0,
          paymentMode: "",
          remarks: customer.remarks || "Opening balance",
          createdAt: customer.createdAt || new Date().toISOString()
        });
      }
    });

    db.sales.forEach(function (sale) {
      pushLedgerEvent(eventsByCustomer, sale.customerId, {
        date: sale.date,
        type: "Sale",
        billNumber: sale.id,
        debit: toNumber(sale.totalAmount),
        credit: 0,
        itemName: sale.itemName || "",
        brand: sale.brand || "",
        size: sale.size || "",
        category: sale.category || "",
        quantity: toNumber(sale.quantity),
        cashAmount: 0,
        bankAmount: 0,
        paymentMode: sale.paymentMode || "",
        remarks: sale.remarks || "",
        createdAt: sale.createdAt || new Date().toISOString()
      });

      if (toNumber(sale.paymentReceived) > 0) {
        pushLedgerEvent(eventsByCustomer, sale.customerId, {
          date: sale.date,
          type: "Payment",
          billNumber: sale.id,
          debit: 0,
          credit: toNumber(sale.paymentReceived),
          itemName: sale.itemName || "",
          brand: sale.brand || "",
          size: sale.size || "",
          category: sale.category || "",
          quantity: toNumber(sale.quantity),
          cashAmount: getSaleCashReceived(sale),
          bankAmount: getSaleBankReceived(sale),
          paymentMode: sale.paymentMode || "",
          remarks: "Received against sale",
          createdAt: addTimeOffset(sale.createdAt, 1)
        });
      }
    });

    db.customerReturns.forEach(function (customerReturn) {
      pushLedgerEvent(eventsByCustomer, customerReturn.customerId, {
        date: customerReturn.date,
        type: "Return",
        billNumber: customerReturn.id,
        debit: 0,
        credit: toNumber(customerReturn.totalAmount),
        itemName: customerReturn.itemName || "",
        brand: customerReturn.brand || "",
        size: customerReturn.size || "",
        category: customerReturn.category || "",
        quantity: toNumber(customerReturn.quantity),
        cashAmount: 0,
        bankAmount: 0,
        paymentMode: customerReturn.refundMode || "",
        remarks: customerReturn.remarks || "Customer return",
        createdAt: customerReturn.createdAt || new Date().toISOString()
      });

      if (toNumber(customerReturn.refundAmount) > 0) {
        pushLedgerEvent(eventsByCustomer, customerReturn.customerId, {
          date: customerReturn.date,
          type: "Refund",
          billNumber: customerReturn.id,
          debit: toNumber(customerReturn.refundAmount),
          credit: 0,
          itemName: customerReturn.itemName || "",
          brand: customerReturn.brand || "",
          size: customerReturn.size || "",
          category: customerReturn.category || "",
          quantity: toNumber(customerReturn.quantity),
          cashAmount: toNumber(customerReturn.cashRefund),
          bankAmount: toNumber(customerReturn.bankRefund),
          paymentMode: customerReturn.refundMode || "",
          remarks: "Refund against return",
          createdAt: addTimeOffset(customerReturn.createdAt, 1)
        });
      }
    });

    db.customerPayments.forEach(function (payment) {
      pushLedgerEvent(eventsByCustomer, payment.customerId, {
        date: payment.date,
        type: "Payment",
        billNumber: payment.referenceNo || payment.id,
        debit: 0,
        credit: toNumber(payment.amount),
        itemName: "",
        brand: "",
        size: "",
        category: "",
        quantity: "",
        cashAmount: paymentCashAmount(payment.amount, payment.paymentMode),
        bankAmount: paymentBankAmount(payment.amount, payment.paymentMode),
        paymentMode: payment.paymentMode || "",
        remarks: payment.remarks || "",
        createdAt: payment.createdAt || new Date().toISOString()
      });
    });

    db.customerLedger = [];
    Object.keys(eventsByCustomer).forEach(function (customerId) {
      var customer = customerMap[customerId];
      var balance = 0;
      eventsByCustomer[customerId].sort(compareEvents).forEach(function (event) {
        balance += toNumber(event.debit) - toNumber(event.credit);
        if (customer) {
          customer.currentBalance = balance;
        }
        db.customerLedger.push({
          id: "CL-" + pad(db.customerLedger.length + 1),
          customerId: customerId,
          customerName: customer ? customer.customerName : "",
          date: event.date || today(),
          type: event.type,
          billNumber: event.billNumber || "",
          itemName: event.itemName || "",
          brand: event.brand || "",
          size: event.size || "",
          category: event.category || "",
          quantity: event.quantity === undefined ? "" : event.quantity,
          debit: toNumber(event.debit),
          credit: toNumber(event.credit),
          cashAmount: toNumber(event.cashAmount),
          bankAmount: toNumber(event.bankAmount),
          runningBalance: balance,
          paymentMode: event.paymentMode || "",
          remarks: event.remarks || "",
          createdAt: event.createdAt || new Date().toISOString()
        });
      });
    });
  }

  function rebuildSupplierLedger(supplierMap) {
    var eventsBySupplier = {};

    db.suppliers.forEach(function (supplier) {
      if (toNumber(supplier.openingBalance) !== 0) {
        pushLedgerEvent(eventsBySupplier, supplier.id, {
          date: supplier.createdAtDate || today(),
          type: "Adjustment",
          invoiceNumber: "Opening",
          debit: Math.max(-toNumber(supplier.openingBalance), 0),
          credit: Math.max(toNumber(supplier.openingBalance), 0),
          itemName: "",
          brand: "",
          size: "",
          category: "",
          quantity: "",
          cashAmount: 0,
          bankAmount: 0,
          paymentMode: "",
          remarks: supplier.remarks || "Opening balance",
          createdAt: supplier.createdAt || new Date().toISOString()
        });
      }
    });

    db.purchases.forEach(function (purchase) {
      pushLedgerEvent(eventsBySupplier, purchase.supplierId, {
        date: purchase.date,
        type: "Purchase",
        invoiceNumber: purchase.invoiceNo || purchase.id,
        debit: 0,
        credit: toNumber(purchase.totalAmount),
        itemName: purchase.itemName || "",
        brand: purchase.brand || "",
        size: purchase.size || "",
        category: purchase.category || "",
        quantity: toNumber(purchase.quantity),
        cashAmount: 0,
        bankAmount: 0,
        paymentMode: purchase.paymentMode || "",
        remarks: purchase.remarks || "",
        createdAt: purchase.createdAt || new Date().toISOString()
      });

      if (toNumber(purchase.paidAmount) > 0) {
        pushLedgerEvent(eventsBySupplier, purchase.supplierId, {
          date: purchase.date,
          type: "Payment",
          invoiceNumber: purchase.invoiceNo || purchase.id,
          debit: toNumber(purchase.paidAmount),
          credit: 0,
          itemName: purchase.itemName || "",
          brand: purchase.brand || "",
          size: purchase.size || "",
          category: purchase.category || "",
          quantity: toNumber(purchase.quantity),
          cashAmount: paymentCashAmount(purchase.paidAmount, purchase.paymentMode),
          bankAmount: paymentBankAmount(purchase.paidAmount, purchase.paymentMode),
          paymentMode: purchase.paymentMode || "",
          remarks: "Paid against purchase",
          createdAt: addTimeOffset(purchase.createdAt, 1)
        });
      }
    });

    db.supplierPayments.forEach(function (payment) {
      pushLedgerEvent(eventsBySupplier, payment.supplierId, {
        date: payment.date,
        type: "Payment",
        invoiceNumber: payment.referenceNo || payment.id,
        debit: toNumber(payment.amount),
        credit: 0,
        itemName: "",
        brand: "",
        size: "",
        category: "",
        quantity: "",
        cashAmount: paymentCashAmount(payment.amount, payment.paymentMode),
        bankAmount: paymentBankAmount(payment.amount, payment.paymentMode),
        paymentMode: payment.paymentMode || "",
        remarks: payment.remarks || "",
        createdAt: payment.createdAt || new Date().toISOString()
      });
    });

    db.supplierLedger = [];
    Object.keys(eventsBySupplier).forEach(function (supplierId) {
      var supplier = supplierMap[supplierId];
      var balance = 0;
      eventsBySupplier[supplierId].sort(compareEvents).forEach(function (event) {
        balance += toNumber(event.credit) - toNumber(event.debit);
        if (supplier) {
          supplier.currentBalance = balance;
        }
        db.supplierLedger.push({
          id: "SL-" + pad(db.supplierLedger.length + 1),
          supplierId: supplierId,
          supplierName: supplier ? supplier.supplierName : "",
          date: event.date || today(),
          type: event.type,
          invoiceNumber: event.invoiceNumber || "",
          itemName: event.itemName || "",
          brand: event.brand || "",
          size: event.size || "",
          category: event.category || "",
          quantity: event.quantity === undefined ? "" : event.quantity,
          debit: toNumber(event.debit),
          credit: toNumber(event.credit),
          cashAmount: toNumber(event.cashAmount),
          bankAmount: toNumber(event.bankAmount),
          runningBalance: balance,
          paymentMode: event.paymentMode || "",
          remarks: event.remarks || "",
          createdAt: event.createdAt || new Date().toISOString()
        });
      });
    });
  }

  function pushLedgerEvent(target, id, event) {
    if (!id) {
      return;
    }
    if (!target[id]) {
      target[id] = [];
    }
    target[id].push(event);
  }

  function bindStaticEvents() {
    document.querySelectorAll(".nav-link").forEach(function (button) {
      button.addEventListener("click", function () {
        switchView(button.dataset.view);
      });
    });

    document.getElementById("menuToggle").addEventListener("click", function () {
      document.getElementById("sidebar").classList.toggle("open");
    });
    document.getElementById("logoutBtn").addEventListener("click", logout);

    document.getElementById("modalCloseBtn").addEventListener("click", closeModal);
    document.getElementById("modalBackdrop").addEventListener("click", function (event) {
      if (event.target.id === "modalBackdrop") {
        closeModal();
      }
    });

    bindInput("itemSearch", renderItems);
    bindInput("customerSearch", renderCustomers);
    bindInput("supplierSearch", renderSuppliers);
    bindInput("purchaseSearch", renderPurchases);
    bindInput("saleSearch", renderSales);
    bindInput("returnSearch", renderReturns);
    bindInput("customerPaymentSearch", renderPayments);
    bindInput("supplierPaymentSearch", renderPayments);
    bindInput("expenseSearch", renderExpenses);
    bindInput("ledgerSearch", renderLedgers);
    bindInput("reportSearch", renderReports);

    document.getElementById("addItemBtn").addEventListener("click", function () { openItemForm(); });
    document.getElementById("addCustomerBtn").addEventListener("click", function () { openCustomerForm(); });
    document.getElementById("addSupplierBtn").addEventListener("click", function () { openSupplierForm(); });
    document.getElementById("addPurchaseBtn").addEventListener("click", function () { openPurchaseForm(); });
    document.getElementById("addSaleBtn").addEventListener("click", function () { openSaleForm(); });
    document.getElementById("addReturnBtn").addEventListener("click", function () { openReturnForm(); });
    document.getElementById("addCustomerPaymentBtn").addEventListener("click", function () { openCustomerPaymentForm(); });
    document.getElementById("addSupplierPaymentBtn").addEventListener("click", function () { openSupplierPaymentForm(); });
    document.getElementById("addExpenseBtn").addEventListener("click", function () { openExpenseForm(); });

    document.getElementById("itemsCsvBtn").addEventListener("click", function () {
      exportCsv("items.csv", db.items, getItemColumns());
    });
    document.getElementById("customersCsvBtn").addEventListener("click", function () {
      exportCsv("customers.csv", db.customers, getCustomerColumns());
    });
    document.getElementById("suppliersCsvBtn").addEventListener("click", function () {
      exportCsv("suppliers.csv", db.suppliers, getSupplierColumns());
    });
    document.getElementById("purchasesCsvBtn").addEventListener("click", function () {
      exportCsv("purchases.csv", db.purchases, getPurchaseColumns());
    });
    document.getElementById("salesCsvBtn").addEventListener("click", function () {
      exportCsv("sales.csv", db.sales, getSaleColumns());
    });
    document.getElementById("returnsCsvBtn").addEventListener("click", function () {
      exportCsv("customer-returns.csv", db.customerReturns, getReturnColumns());
    });
    document.getElementById("customerPaymentsCsvBtn").addEventListener("click", function () {
      exportCsv("customer-payments.csv", db.customerPayments, getCustomerPaymentColumns());
    });
    document.getElementById("supplierPaymentsCsvBtn").addEventListener("click", function () {
      exportCsv("supplier-payments.csv", db.supplierPayments, getSupplierPaymentColumns());
    });
    document.getElementById("expensesCsvBtn").addEventListener("click", function () {
      exportCsv("expenses.csv", db.expenses, getExpenseColumns());
    });

    document.getElementById("ledgerType").addEventListener("change", renderLedgers);
    document.getElementById("ledgerParty").addEventListener("change", renderLedgers);
    document.getElementById("ledgerPrintBtn").addEventListener("click", printCurrentLedger);
    document.getElementById("ledgerCsvBtn").addEventListener("click", exportCurrentLedger);

    ["reportType", "reportFrom", "reportTo"].forEach(function (id) {
      document.getElementById(id).addEventListener("change", renderReports);
    });
    document.getElementById("reportPrintBtn").addEventListener("click", function () {
      if (lastReport) {
        printTable(lastReport.title, lastReport.columns, lastReport.rows, lastReport.summaryHtml);
      }
    });
    document.getElementById("reportCsvBtn").addEventListener("click", function () {
      if (lastReport) {
        exportCsv(slug(lastReport.title) + ".csv", lastReport.rows, lastReport.columns);
      }
    });

    document.getElementById("exportJsonBtn").addEventListener("click", exportJsonBackup);
    document.getElementById("importJsonInput").addEventListener("change", importJsonBackup);
    document.getElementById("clearDataBtn").addEventListener("click", clearAllData);
    document.getElementById("backupCsvBtn").addEventListener("click", exportSelectedBackupCsv);
    document.getElementById("importCsvUrlBtn").addEventListener("click", importCsvFromUrl);
    document.getElementById("importCsvFileInput").addEventListener("change", importCsvFromFile);
    document.getElementById("saveSheetSyncUrlBtn").addEventListener("click", saveSheetSyncSettings);
    document.getElementById("pullSheetBtn").addEventListener("click", pullSheetDatabase);
    document.getElementById("pushSheetBtn").addEventListener("click", pushSheetDatabase);
    document.getElementById("autoSheetSync").addEventListener("change", saveSheetSyncSettings);
  }

  function bindInput(id, handler) {
    var element = document.getElementById(id);
    if (element) {
      element.addEventListener("input", handler);
    }
  }

  function switchView(view) {
    if (isDashboardPreview() && view !== "dashboard") {
      alert("Please login to access this section.");
      view = "dashboard";
    }
    currentView = view;
    document.querySelectorAll(".nav-link").forEach(function (button) {
      button.classList.toggle("active", button.dataset.view === view);
    });
    document.querySelectorAll(".view").forEach(function (section) {
      section.classList.toggle("active", section.id === "view-" + view);
    });
    document.getElementById("viewTitle").textContent = VIEW_TITLES[view] || "Dashboard";
    document.getElementById("sidebar").classList.remove("open");
    renderAll();
    updateAccessMode();
  }

  function renderAll() {
    renderDashboard();
    renderItems();
    renderCustomers();
    renderSuppliers();
    renderPurchases();
    renderSales();
    renderReturns();
    renderPayments();
    renderExpenses();
    renderLedgers();
    renderReports();
  }

  function renderDashboard() {
    var todayValue = today();
    var stockValue = sum(db.items, function (item) {
      return toNumber(item.currentQty) * toNumber(item.purchaseRate);
    });
    var totalPurchases = sum(db.purchases, "totalAmount");
    var totalReturns = sum(db.customerReturns, "totalAmount");
    var totalSales = sum(db.sales, "totalAmount") - totalReturns;
    var grossProfit = sum(db.sales, "profitAmount") - sum(db.customerReturns, "profitImpact");
    var totalExpenses = sum(db.expenses, "amount");
    var customerPending = sum(db.customers, function (customer) {
      return Math.max(toNumber(customer.currentBalance), 0);
    });
    var supplierPending = sum(db.suppliers, function (supplier) {
      return Math.max(toNumber(supplier.currentBalance), 0);
    });
    var dailyExpenses = sum(db.expenses.filter(function (expense) {
      return expense.date === todayValue;
    }), "amount");
    var cashReceived = getReceivedTotal(todayValue, ["Cash"]);
    var onlineReceived = getReceivedTotal(todayValue, ["Online", "Bank", "UPI"]);
    var cashPaidOut = getPaidOutTotal(todayValue, ["Cash"]);
    var onlinePaidOut = getPaidOutTotal(todayValue, ["Online", "Bank", "UPI"]);
    var lowStock = getLowStockItems();
    var todaySales = db.sales.filter(function (sale) {
      return sale.date === todayValue;
    }).slice().sort(newestFirst);
    var todayCreditSales = sum(todaySales, "balanceAmount");

    var metrics = [
      ["Total stock value", formatMoney(stockValue), db.items.length + " items"],
      ["Total purchases", formatMoney(totalPurchases), db.purchases.length + " bills"],
      ["Net sales", formatMoney(totalSales), db.sales.length + " invoices"],
      ["Customer returns", formatMoney(totalReturns), db.customerReturns.length + " returns", totalReturns > 0 ? "warn" : ""],
      ["Total profit/loss", formatMoney(grossProfit - totalExpenses), "After expenses", grossProfit - totalExpenses >= 0 ? "good" : "danger"],
      ["Customer pending", formatMoney(customerPending), "Receivable"],
      ["Supplier pending", formatMoney(supplierPending), "Payable", supplierPending > 0 ? "warn" : "good"],
      ["Daily expenses", formatMoney(dailyExpenses), todayValue],
      ["Cash received", formatMoney(cashReceived), "Today"],
      ["Online received", formatMoney(onlineReceived), "Today"],
      ["Low stock alerts", String(lowStock.length), "Limit " + LOW_STOCK_LIMIT, lowStock.length ? "danger" : "good"]
    ];

    var container = document.getElementById("dashboardMetrics");
    container.innerHTML = "";
    metrics.forEach(function (metric) {
      var card = document.createElement("article");
      card.className = "metric-card " + (metric[3] || "");
      card.innerHTML = "<h3>" + escapeHtml(metric[0]) + "</h3>" +
        "<div class=\"metric-value\">" + escapeHtml(metric[1]) + "</div>" +
        "<div class=\"metric-note\">" + escapeHtml(metric[2]) + "</div>";
      container.appendChild(card);
    });

    renderTable("dashboardLowStock", [
      { key: "itemName", label: "Item" },
      { key: "brand", label: "Brand" },
      { key: "size", label: "Size" },
      { key: "currentQty", label: "Qty", render: function (row) { return formatNumber(row.currentQty); } }
    ], lowStock.slice(0, 8), null, "No low stock items");

    renderTable("dashboardRecent", [
      { key: "date", label: "Date" },
      { key: "type", label: "Type" },
      { key: "name", label: "Details" },
      { key: "amount", label: "Amount", render: function (row) { return row.amount === "" ? "" : formatMoney(row.amount); } }
    ], getRecentActivity(), null, "No transactions yet");

    renderTable("dashboardTodaySales", [
      { key: "id", label: "Sale ID" },
      { key: "customerName", label: "Party" },
      { key: "itemName", label: "Item" },
      { key: "quantity", label: "Qty", render: numberCell },
      { key: "cashReceived", label: "Cash", render: moneyCell },
      { key: "bankReceived", label: "Bank", render: moneyCell },
      { key: "balanceAmount", label: "Balance", render: moneyCell }
    ], todaySales.slice(0, 8), null, "No sales updated today");

    document.getElementById("dashboardPaymentMix").innerHTML = buildSummaryHtml([
      ["Cash in", formatMoney(cashReceived)],
      ["Bank in", formatMoney(onlineReceived)],
      ["Credit today", formatMoney(todayCreditSales)],
      ["Cash out", formatMoney(cashPaidOut)],
      ["Bank out", formatMoney(onlinePaidOut)],
      ["Net cash", formatMoney(cashReceived - cashPaidOut)]
    ]);

    renderTable("dashboardPartyBalances", [
      { key: "partyType", label: "Type" },
      { key: "partyName", label: "Party" },
      { key: "balanceType", label: "Balance type" },
      { key: "balance", label: "Balance", render: moneyCell }
    ], getDashboardPartyBalances(), null, "No pending party balances");

    renderTable("dashboardTopItems", [
      { key: "itemName", label: "Item" },
      { key: "quantity", label: "Qty sold", render: numberCell },
      { key: "sales", label: "Sales", render: moneyCell },
      { key: "profit", label: "Profit", render: moneyCell }
    ], getDashboardTopItems(), null, "No item movement yet");

    renderDashboardCharts();
  }

  function renderItems() {
    var query = getValue("itemSearch");
    var rows = db.items.filter(function (item) { return matches(item, query); });
    renderTable("itemsTable", getItemColumns(), rows, function (row) {
      return [
        { label: "Edit", onClick: function () { openItemForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deleteItem(row); } }
      ];
    }, "No items found");
  }

  function renderCustomers() {
    var query = getValue("customerSearch");
    var rows = db.customers.filter(function (customer) { return matches(customer, query); });
    renderTable("customersTable", getCustomerColumns(), rows, function (row) {
      return [
        { label: "Ledger", onClick: function () { openLedgerFor("customer", row.id); } },
        { label: "Edit", onClick: function () { openCustomerForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deleteCustomer(row); } }
      ];
    }, "No customers found");
  }

  function renderSuppliers() {
    var query = getValue("supplierSearch");
    var rows = db.suppliers.filter(function (supplier) { return matches(supplier, query); });
    renderTable("suppliersTable", getSupplierColumns(), rows, function (row) {
      return [
        { label: "Ledger", onClick: function () { openLedgerFor("supplier", row.id); } },
        { label: "Edit", onClick: function () { openSupplierForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deleteSupplier(row); } }
      ];
    }, "No suppliers found");
  }

  function renderPurchases() {
    var query = getValue("purchaseSearch");
    var rows = db.purchases.filter(function (purchase) { return matches(purchase, query); }).slice().sort(newestFirst);
    renderTable("purchasesTable", getPurchaseColumns(), rows, function (row) {
      return [
        { label: "Edit", onClick: function () { openPurchaseForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deletePurchase(row); } }
      ];
    }, "No purchases found");
  }

  function renderSales() {
    var query = getValue("saleSearch");
    var rows = db.sales.filter(function (sale) { return matches(sale, query); }).slice().sort(newestFirst);
    renderTable("salesTable", getSaleColumns(), rows, function (row) {
      return [
        { label: "Print", onClick: function () { printInvoice(row); } },
        { label: "Edit", onClick: function () { openSaleForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deleteSale(row); } }
      ];
    }, "No sales found");
  }

  function renderReturns() {
    var query = getValue("returnSearch");
    var rows = db.customerReturns.filter(function (customerReturn) { return matches(customerReturn, query); }).slice().sort(newestFirst);
    renderTable("returnsTable", getReturnColumns(), rows, function (row) {
      return [
        { label: "Edit", onClick: function () { openReturnForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deleteReturn(row); } }
      ];
    }, "No customer returns found");
  }

  function renderPayments() {
    var customerQuery = getValue("customerPaymentSearch");
    var supplierQuery = getValue("supplierPaymentSearch");
    var customerRows = db.customerPayments.filter(function (payment) { return matches(payment, customerQuery); }).slice().sort(newestFirst);
    var supplierRows = db.supplierPayments.filter(function (payment) { return matches(payment, supplierQuery); }).slice().sort(newestFirst);

    renderTable("customerPaymentsTable", getCustomerPaymentColumns(), customerRows, function (row) {
      return [
        { label: "Edit", onClick: function () { openCustomerPaymentForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deleteCustomerPayment(row); } }
      ];
    }, "No customer payments");

    renderTable("supplierPaymentsTable", getSupplierPaymentColumns(), supplierRows, function (row) {
      return [
        { label: "Edit", onClick: function () { openSupplierPaymentForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deleteSupplierPayment(row); } }
      ];
    }, "No supplier payments");
  }

  function renderExpenses() {
    var query = getValue("expenseSearch");
    var rows = db.expenses.filter(function (expense) { return matches(expense, query); }).slice().sort(newestFirst);
    renderTable("expensesTable", getExpenseColumns(), rows, function (row) {
      return [
        { label: "Edit", onClick: function () { openExpenseForm(row); } },
        { label: "Delete", className: "danger-btn", onClick: function () { deleteExpense(row); } }
      ];
    }, "No expenses found");
  }

  function renderLedgers() {
    var type = getValue("ledgerType") || "customer";
    var partySelect = document.getElementById("ledgerParty");
    var currentParty = partySelect.value;
    var parties = type === "customer" ? db.customers : db.suppliers;
    partySelect.innerHTML = "<option value=\"\">All parties</option>" + parties.map(function (party) {
      var name = type === "customer" ? party.customerName : party.supplierName;
      return "<option value=\"" + escapeAttr(party.id) + "\">" + escapeHtml(name) + "</option>";
    }).join("");
    if (currentParty && parties.some(function (party) { return party.id === currentParty; })) {
      partySelect.value = currentParty;
    }

    var ledgerRows = type === "customer" ? db.customerLedger : db.supplierLedger;
    var partyId = partySelect.value;
    var query = getValue("ledgerSearch");
    var columns = getLedgerColumns(type);
    var rows = ledgerRows.filter(function (row) {
      var matchesParty = !partyId || row.customerId === partyId || row.supplierId === partyId;
      return matchesParty && matches(row, query);
    });

    document.getElementById("ledgerSummary").innerHTML = buildSummaryHtml(buildLedgerSummary(type, partyId, rows));
    renderTable("ledgerTable", columns, rows, null, "No ledger entries");
  }

  function renderReports() {
    var type = getValue("reportType") || "dailySales";
    var from = getValue("reportFrom");
    var to = getValue("reportTo");
    var query = getValue("reportSearch");
    var report = buildReport(type, from, to);
    var rows = report.rows.filter(function (row) { return matches(row, query); });
    report.rows = rows;
    report.summaryHtml = buildSummaryHtml(report.summary || []);
    lastReport = report;

    document.getElementById("reportSummary").innerHTML = report.summaryHtml;
    renderTable("reportTable", report.columns, rows, null, "No report data");
  }

  function openItemForm(existing) {
    var isEdit = Boolean(existing);
    openForm(isEdit ? "Edit item" : "Add item", [
      { name: "id", label: "Item ID", value: existing ? existing.id : nextId("ITM", db.items), readonly: true, required: true },
      { name: "itemName", label: "Item name", value: existing && existing.itemName, required: true },
      { name: "brand", label: "Brand", value: existing && existing.brand },
      { name: "size", label: "Size", value: existing && existing.size },
      { name: "category", label: "Category", value: existing ? existing.category : "", required: true },
      { name: "imageUrl", label: "Image URL", value: existing ? editableItemImageUrl(existing) : "", placeholder: "https://example.com/item.jpg", full: true },
      { name: "imageFile", label: "Upload image", type: "file", accept: "image/*", full: true },
      { name: "unit", label: "Unit", value: existing && existing.unit, placeholder: "pcs, kg, box" },
      { name: "openingQty", label: "Opening quantity", type: "number", min: "0", step: "0.01", value: existing ? existing.openingQty : 0, required: true },
      { name: "currentQty", label: "Current quantity", type: "number", value: existing ? existing.currentQty : 0, readonly: true, hint: "Calculated from opening quantity, purchases, and sales." },
      { name: "purchaseRate", label: "Purchase rate", type: "number", min: "0", step: "0.01", value: existing ? existing.purchaseRate : 0, required: true },
      { name: "sellingRate", label: "Selling rate", type: "number", min: "0", step: "0.01", value: existing ? existing.sellingRate : 0, required: true },
      { name: "labourCharge", label: "Labour charge", type: "number", min: "0", step: "0.01", value: existing ? existing.labourCharge : 0 },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      var record = {
        id: values.id,
        itemName: values.itemName.trim(),
        brand: values.brand.trim(),
        size: values.size.trim(),
        category: normalizeItemCategory(values.category),
        imageUrl: normalizeItemImageUrl(values.imageUrl),
        unit: values.unit.trim(),
        openingQty: toNumber(values.openingQty),
        currentQty: toNumber(values.openingQty),
        purchaseRate: toNumber(values.purchaseRate),
        sellingRate: toNumber(values.sellingRate),
        labourCharge: toNumber(values.labourCharge),
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      if (!record.imageUrl) {
        record.imageUrl = buildItemPlaceholderImage(record);
      }
      var nextItems = db.items.filter(function (row) { return row.id !== record.id; }).concat(record);
      var stockError = validateStockStateForItems(nextItems, db.purchases, db.sales, db.customerReturns);
      if (stockError) {
        alert(stockError);
        return false;
      }
      upsert(db.items, record);
      recalculateAndSave();
    }, {
      afterRender: function (form) {
        var opening = form.elements.openingQty;
        var current = form.elements.currentQty;
        opening.addEventListener("input", function () {
          if (!isEdit) {
            current.value = opening.value;
          }
        });
        setupItemImagePreview(form);
      }
    });
  }

  function openCustomerForm(existing) {
    var isEdit = Boolean(existing);
    openForm(isEdit ? "Edit customer" : "Add customer", [
      { name: "id", label: "Customer ID", value: existing ? existing.id : nextId("CUS", db.customers), readonly: true, required: true },
      { name: "customerName", label: "Customer name", value: existing && existing.customerName, required: true },
      { name: "mobile", label: "Mobile", value: existing && existing.mobile },
      { name: "address", label: "Address", value: existing && existing.address, full: true },
      { name: "openingBalance", label: "Opening balance", type: "number", step: "0.01", value: existing ? existing.openingBalance : 0 },
      { name: "currentBalance", label: "Current balance", type: "number", value: existing ? existing.currentBalance : 0, readonly: true, hint: "Maintained by ledger entries." },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      var record = {
        id: values.id,
        customerName: values.customerName.trim(),
        mobile: values.mobile.trim(),
        address: values.address.trim(),
        openingBalance: toNumber(values.openingBalance),
        currentBalance: existing ? toNumber(existing.currentBalance) : toNumber(values.openingBalance),
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        createdAtDate: existing ? existing.createdAtDate : today(),
        updatedAt: new Date().toISOString()
      };
      upsert(db.customers, record);
      recalculateAndSave();
    });
  }

  function openSupplierForm(existing) {
    openForm(existing ? "Edit supplier" : "Add supplier", [
      { name: "id", label: "Supplier ID", value: existing ? existing.id : nextId("SUP", db.suppliers), readonly: true, required: true },
      { name: "supplierName", label: "Supplier name", value: existing && existing.supplierName, required: true },
      { name: "mobile", label: "Mobile", value: existing && existing.mobile },
      { name: "address", label: "Address", value: existing && existing.address, full: true },
      { name: "openingBalance", label: "Opening balance", type: "number", step: "0.01", value: existing ? existing.openingBalance : 0 },
      { name: "currentBalance", label: "Current balance", type: "number", value: existing ? existing.currentBalance : 0, readonly: true, hint: "Maintained by ledger entries." },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      var record = {
        id: values.id,
        supplierName: values.supplierName.trim(),
        mobile: values.mobile.trim(),
        address: values.address.trim(),
        openingBalance: toNumber(values.openingBalance),
        currentBalance: existing ? toNumber(existing.currentBalance) : toNumber(values.openingBalance),
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        createdAtDate: existing ? existing.createdAtDate : today(),
        updatedAt: new Date().toISOString()
      };
      upsert(db.suppliers, record);
      recalculateAndSave();
    });
  }

  function openPurchaseForm(existing) {
    if (!db.items.length || !db.suppliers.length) {
      alert("Add at least one item and one supplier before creating a purchase.");
      return;
    }

    openForm(existing ? "Edit purchase" : "New purchase", [
      { name: "id", label: "Purchase ID", value: existing ? existing.id : nextId("PUR", db.purchases), readonly: true, required: true },
      { name: "date", label: "Date", type: "date", value: existing ? existing.date : today(), required: true },
      { name: "supplierId", label: "Supplier name", type: "select", options: partyOptions(db.suppliers, "supplierName"), value: existing && existing.supplierId, required: true },
      { name: "invoiceNo", label: "Invoice number", value: existing && existing.invoiceNo },
      { name: "itemId", label: "Item name", type: "select", options: partyOptions(db.items, "itemName"), value: existing && existing.itemId, required: true },
      { name: "brand", label: "Brand", value: existing && existing.brand, readonly: true },
      { name: "size", label: "Size", value: existing && existing.size, readonly: true },
      { name: "category", label: "Category", value: existing && existing.category, readonly: true },
      { name: "quantity", label: "Quantity", type: "number", min: "0.01", step: "0.01", value: existing ? existing.quantity : 1, required: true },
      { name: "rate", label: "Rate", type: "number", min: "0", step: "0.01", value: existing ? existing.rate : 0, required: true },
      { name: "labourCharge", label: "Labour charge", type: "number", min: "0", step: "0.01", value: existing ? existing.labourCharge : 0 },
      { name: "otherCharge", label: "Other charge", type: "number", min: "0", step: "0.01", value: existing ? existing.otherCharge : 0 },
      { name: "discount", label: "Discount", type: "number", min: "0", step: "0.01", value: existing ? existing.discount : 0 },
      { name: "totalAmount", label: "Total amount", type: "number", step: "0.01", value: existing ? existing.totalAmount : 0, readonly: true },
      { name: "paidAmount", label: "Paid amount", type: "number", min: "0", step: "0.01", value: existing ? existing.paidAmount : 0 },
      { name: "paymentMode", label: "Payment mode", type: "select", options: optionsFrom(PAYMENT_MODES), value: existing && existing.paymentMode },
      { name: "balanceAmount", label: "Balance amount", type: "number", step: "0.01", value: existing ? existing.balanceAmount : 0, readonly: true },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      var item = findById(db.items, values.itemId);
      var supplier = findById(db.suppliers, values.supplierId);
      var total = calculateBillTotal(values.quantity, values.rate, values.labourCharge, values.otherCharge, values.discount);
      var paid = toNumber(values.paidAmount);
      if (paid > total) {
        alert("Paid amount cannot be greater than total amount.");
        return false;
      }

      var record = {
        id: values.id,
        date: values.date,
        supplierId: values.supplierId,
        supplierName: supplier ? supplier.supplierName : "",
        invoiceNo: values.invoiceNo.trim(),
        itemId: values.itemId,
        itemName: item ? item.itemName : "",
        brand: item ? item.brand : values.brand,
        size: item ? item.size : values.size,
        category: item ? item.category : values.category,
        quantity: toNumber(values.quantity),
        rate: toNumber(values.rate),
        labourCharge: toNumber(values.labourCharge),
        otherCharge: toNumber(values.otherCharge),
        discount: toNumber(values.discount),
        totalAmount: total,
        paidAmount: paid,
        paymentMode: values.paymentMode || "Cash",
        balanceAmount: total - paid,
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      var nextPurchases = db.purchases.filter(function (purchase) { return purchase.id !== record.id; }).concat(record);
      var stockError = validateStockState(nextPurchases, db.sales);
      if (stockError) {
        alert(stockError);
        return false;
      }

      if (item) {
        item.purchaseRate = record.rate;
      }
      upsert(db.purchases, record);
      recalculateAndSave();
    }, {
      afterRender: setupPurchaseFormCalculations
    });
  }

  function openSaleForm(existing) {
    if (!db.items.length || !db.customers.length) {
      alert("Add at least one item and one customer before creating a sale.");
      return;
    }

    openForm(existing ? "Edit sale" : "Update sale / stock", [
      { name: "id", label: "Sale ID", value: existing ? existing.id : nextId("SAL", db.sales), readonly: true, required: true },
      { name: "date", label: "Date", type: "date", value: existing ? existing.date : today(), required: true },
      { name: "customerId", label: "Customer name", type: "select", options: partyOptions(db.customers, "customerName"), value: existing && existing.customerId, required: true },
      { name: "itemId", label: "Item name", type: "select", options: partyOptions(db.items, "itemName"), value: existing && existing.itemId, required: true },
      { name: "brand", label: "Brand", value: existing && existing.brand, readonly: true },
      { name: "size", label: "Size", value: existing && existing.size, readonly: true },
      { name: "category", label: "Category", value: existing && existing.category, readonly: true },
      { name: "availableQty", label: "Available stock", type: "number", value: "", readonly: true },
      { name: "quantity", label: "Quantity sold", type: "number", min: "0.01", step: "0.01", value: existing ? existing.quantity : 1, required: true },
      { name: "sellingRate", label: "Selling rate", type: "number", min: "0", step: "0.01", value: existing ? existing.sellingRate : 0, required: true },
      { name: "labourCharge", label: "Labour charge", type: "number", min: "0", step: "0.01", value: existing ? existing.labourCharge : 0 },
      { name: "otherCharge", label: "Other charge", type: "number", min: "0", step: "0.01", value: existing ? existing.otherCharge : 0 },
      { name: "discount", label: "Discount", type: "number", min: "0", step: "0.01", value: existing ? existing.discount : 0 },
      { name: "totalAmount", label: "Total amount", type: "number", step: "0.01", value: existing ? existing.totalAmount : 0, readonly: true },
      { name: "cashReceived", label: "Cash received", type: "number", min: "0", step: "0.01", value: existing ? getSaleCashReceived(existing) : 0 },
      { name: "bankReceived", label: "Bank / online received", type: "number", min: "0", step: "0.01", value: existing ? getSaleBankReceived(existing) : 0 },
      { name: "paymentReceived", label: "Total received", type: "number", step: "0.01", value: existing ? existing.paymentReceived : 0, readonly: true },
      { name: "paymentMode", label: "Payment mode", value: existing ? existing.paymentMode : "Credit", readonly: true },
      { name: "balanceAmount", label: "Balance amount", type: "number", step: "0.01", value: existing ? existing.balanceAmount : 0, readonly: true },
      { name: "profitAmount", label: "Profit", type: "number", step: "0.01", value: existing ? existing.profitAmount : 0, readonly: true },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      var item = findById(db.items, values.itemId);
      var customer = findById(db.customers, values.customerId);
      if (!item) {
        alert("Selected item was not found.");
        return false;
      }
      var total = calculateBillTotal(values.quantity, values.sellingRate, values.labourCharge, values.otherCharge, values.discount);
      var cashReceived = toNumber(values.cashReceived);
      var bankReceived = toNumber(values.bankReceived);
      var received = cashReceived + bankReceived;
      if (received > total) {
        alert("Cash plus bank received cannot be greater than total amount.");
        return false;
      }
      var record = {
        id: values.id,
        date: values.date,
        customerId: values.customerId,
        customerName: customer ? customer.customerName : "",
        itemId: values.itemId,
        itemName: item.itemName,
        brand: item.brand,
        size: item.size,
        category: item.category,
        quantity: toNumber(values.quantity),
        sellingRate: toNumber(values.sellingRate),
        labourCharge: toNumber(values.labourCharge),
        otherCharge: toNumber(values.otherCharge),
        discount: toNumber(values.discount),
        totalAmount: total,
        cashReceived: cashReceived,
        bankReceived: bankReceived,
        paymentReceived: received,
        paymentMode: deriveSalePaymentMode(cashReceived, bankReceived, total - received),
        balanceAmount: total - received,
        costAmount: toNumber(values.quantity) * toNumber(item.purchaseRate),
        profitAmount: total - (toNumber(values.quantity) * toNumber(item.purchaseRate)),
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      var nextSales = db.sales.filter(function (sale) { return sale.id !== record.id; }).concat(record);
      var returnedQty = sum(db.customerReturns.filter(function (customerReturn) { return customerReturn.saleId === record.id; }), "quantity");
      if (returnedQty > record.quantity) {
        alert("This sale already has more returned quantity than the edited sale quantity.");
        return false;
      }
      var stockError = validateStockState(db.purchases, nextSales);
      if (stockError) {
        alert(stockError);
        return false;
      }

      upsert(db.sales, record);
      recalculateAndSave();
    }, {
      afterRender: function (form) {
        setupSaleFormCalculations(form, existing);
      }
    });
  }

  function openReturnForm(existing) {
    if (!db.sales.length) {
      alert("Create a sale before recording a customer return.");
      return;
    }

    openForm(existing ? "Edit customer return" : "New customer return", [
      { name: "id", label: "Return ID", value: existing ? existing.id : nextId("RET", db.customerReturns), readonly: true, required: true },
      { name: "date", label: "Date", type: "date", value: existing ? existing.date : today(), required: true },
      { name: "saleId", label: "Original sale", type: "select", options: saleOptions(), value: existing && existing.saleId, required: true },
      { name: "customerName", label: "Customer / party", value: existing && existing.customerName, readonly: true },
      { name: "itemName", label: "Item name", value: existing && existing.itemName, readonly: true },
      { name: "brand", label: "Brand", value: existing && existing.brand, readonly: true },
      { name: "size", label: "Size", value: existing && existing.size, readonly: true },
      { name: "category", label: "Category", value: existing && existing.category, readonly: true },
      { name: "availableReturnQty", label: "Returnable qty", type: "number", value: "", readonly: true },
      { name: "quantity", label: "Quantity returned", type: "number", min: "0.01", step: "0.01", value: existing ? existing.quantity : 1, required: true },
      { name: "rate", label: "Return rate", type: "number", min: "0", step: "0.01", value: existing ? existing.rate : 0, required: true },
      { name: "deduction", label: "Deduction", type: "number", min: "0", step: "0.01", value: existing ? existing.deduction : 0 },
      { name: "totalAmount", label: "Return amount", type: "number", step: "0.01", value: existing ? existing.totalAmount : 0, readonly: true },
      { name: "cashRefund", label: "Cash refund", type: "number", min: "0", step: "0.01", value: existing ? existing.cashRefund : 0 },
      { name: "bankRefund", label: "Bank / online refund", type: "number", min: "0", step: "0.01", value: existing ? existing.bankRefund : 0 },
      { name: "refundAmount", label: "Total refund", type: "number", step: "0.01", value: existing ? existing.refundAmount : 0, readonly: true },
      { name: "refundMode", label: "Refund mode", value: existing ? existing.refundMode : "Credit adjustment", readonly: true },
      { name: "balanceAdjustment", label: "Balance adjustment", type: "number", step: "0.01", value: existing ? existing.balanceAdjustment : 0, readonly: true },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      var sale = findById(db.sales, values.saleId);
      if (!sale) {
        alert("Original sale was not found.");
        return false;
      }
      var item = findById(db.items, sale.itemId);
      var quantity = toNumber(values.quantity);
      var returnable = getReturnableQty(sale.id, existing ? existing.id : "");
      if (quantity <= 0 || quantity > returnable) {
        alert("Returned quantity cannot be more than the returnable quantity.");
        return false;
      }
      var total = calculateReturnTotal(quantity, values.rate, values.deduction);
      var cashRefund = toNumber(values.cashRefund);
      var bankRefund = toNumber(values.bankRefund);
      var refund = cashRefund + bankRefund;
      if (refund > total) {
        alert("Cash plus bank refund cannot be greater than return amount.");
        return false;
      }
      var cost = quantity * getSaleUnitCost(sale);
      var record = {
        id: values.id,
        date: values.date,
        saleId: sale.id,
        customerId: sale.customerId,
        customerName: sale.customerName,
        itemId: sale.itemId,
        itemName: sale.itemName,
        brand: sale.brand,
        size: sale.size,
        category: sale.category,
        quantity: quantity,
        rate: toNumber(values.rate),
        deduction: toNumber(values.deduction),
        totalAmount: total,
        cashRefund: cashRefund,
        bankRefund: bankRefund,
        refundAmount: refund,
        refundMode: deriveReturnRefundMode(cashRefund, bankRefund, total - refund),
        balanceAdjustment: total - refund,
        costAmount: cost,
        profitImpact: total - cost,
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      if (item) {
        record.purchaseRate = item.purchaseRate;
      }
      upsert(db.customerReturns, record);
      recalculateAndSave();
    }, {
      afterRender: function (form) {
        setupReturnFormCalculations(form, existing);
      }
    });
  }

  function openCustomerPaymentForm(existing) {
    if (!db.customers.length) {
      alert("Add a customer before receiving payment.");
      return;
    }
    openForm(existing ? "Edit customer payment" : "Customer payment", [
      { name: "id", label: "Payment ID", value: existing ? existing.id : nextId("CPY", db.customerPayments), readonly: true, required: true },
      { name: "date", label: "Date", type: "date", value: existing ? existing.date : today(), required: true },
      { name: "customerId", label: "Customer name", type: "select", options: partyOptions(db.customers, "customerName"), value: existing && existing.customerId, required: true },
      { name: "amount", label: "Amount received", type: "number", min: "0.01", step: "0.01", value: existing ? existing.amount : 0, required: true },
      { name: "paymentMode", label: "Payment mode", type: "select", options: optionsFrom(PAYMENT_MODES), value: existing && existing.paymentMode },
      { name: "referenceNo", label: "Reference number", value: existing && existing.referenceNo },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      var customer = findById(db.customers, values.customerId);
      upsert(db.customerPayments, {
        id: values.id,
        date: values.date,
        customerId: values.customerId,
        customerName: customer ? customer.customerName : "",
        amount: toNumber(values.amount),
        paymentMode: values.paymentMode || "Cash",
        referenceNo: values.referenceNo.trim(),
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      recalculateAndSave();
    });
  }

  function openSupplierPaymentForm(existing) {
    if (!db.suppliers.length) {
      alert("Add a supplier before making payment.");
      return;
    }
    openForm(existing ? "Edit supplier payment" : "Supplier payment", [
      { name: "id", label: "Payment ID", value: existing ? existing.id : nextId("SPY", db.supplierPayments), readonly: true, required: true },
      { name: "date", label: "Date", type: "date", value: existing ? existing.date : today(), required: true },
      { name: "supplierId", label: "Supplier name", type: "select", options: partyOptions(db.suppliers, "supplierName"), value: existing && existing.supplierId, required: true },
      { name: "amount", label: "Amount paid", type: "number", min: "0.01", step: "0.01", value: existing ? existing.amount : 0, required: true },
      { name: "paymentMode", label: "Payment mode", type: "select", options: optionsFrom(PAYMENT_MODES), value: existing && existing.paymentMode },
      { name: "referenceNo", label: "Reference number", value: existing && existing.referenceNo },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      var supplier = findById(db.suppliers, values.supplierId);
      upsert(db.supplierPayments, {
        id: values.id,
        date: values.date,
        supplierId: values.supplierId,
        supplierName: supplier ? supplier.supplierName : "",
        amount: toNumber(values.amount),
        paymentMode: values.paymentMode || "Cash",
        referenceNo: values.referenceNo.trim(),
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      recalculateAndSave();
    });
  }

  function openExpenseForm(existing) {
    openForm(existing ? "Edit expense" : "Add expense", [
      { name: "id", label: "Expense ID", value: existing ? existing.id : nextId("EXP", db.expenses), readonly: true, required: true },
      { name: "date", label: "Date", type: "date", value: existing ? existing.date : today(), required: true },
      { name: "category", label: "Category", type: "select", options: optionsFrom(EXPENSE_CATEGORIES), value: existing && existing.category, required: true },
      { name: "description", label: "Description", value: existing && existing.description, required: true },
      { name: "amount", label: "Amount", type: "number", min: "0.01", step: "0.01", value: existing ? existing.amount : 0, required: true },
      { name: "paymentMode", label: "Payment mode", type: "select", options: optionsFrom(PAYMENT_MODES), value: existing && existing.paymentMode },
      { name: "paidTo", label: "Paid to", value: existing && existing.paidTo },
      { name: "remarks", label: "Remarks", type: "textarea", value: existing && existing.remarks, full: true }
    ], function (values) {
      upsert(db.expenses, {
        id: values.id,
        date: values.date,
        category: values.category,
        description: values.description.trim(),
        amount: toNumber(values.amount),
        paymentMode: values.paymentMode || "Cash",
        paidTo: values.paidTo.trim(),
        remarks: values.remarks.trim(),
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      recalculateAndSave();
    });
  }

  function setupPurchaseFormCalculations(form) {
    var itemSelect = form.elements.itemId;
    var fields = ["quantity", "rate", "labourCharge", "otherCharge", "discount", "paidAmount"];

    function fillItem() {
      var item = findById(db.items, itemSelect.value);
      if (!item) {
        return;
      }
      form.elements.brand.value = item.brand || "";
      form.elements.size.value = item.size || "";
      form.elements.category.value = item.category || "";
      if (!toNumber(form.elements.rate.value)) {
        form.elements.rate.value = item.purchaseRate || 0;
      }
      calculate();
    }

    function calculate() {
      var total = calculateBillTotal(form.elements.quantity.value, form.elements.rate.value, form.elements.labourCharge.value, form.elements.otherCharge.value, form.elements.discount.value);
      var paid = toNumber(form.elements.paidAmount.value);
      form.elements.totalAmount.value = round(total);
      form.elements.balanceAmount.value = round(total - paid);
    }

    itemSelect.addEventListener("change", fillItem);
    fields.forEach(function (name) {
      form.elements[name].addEventListener("input", calculate);
    });
    fillItem();
  }

  function setupItemImagePreview(form) {
    var imageInput = form.elements.imageUrl;
    var fileInput = form.elements.imageFile;
    if (!imageInput) {
      return;
    }

    var preview = document.createElement("div");
    preview.className = "item-image-preview";
    preview.innerHTML = "<img alt=\"Item image preview\"><span></span>";
    imageInput.parentElement.appendChild(preview);

    var previewImage = preview.querySelector("img");
    var previewText = preview.querySelector("span");

    function previewSource() {
      return {
        itemName: form.elements.itemName ? form.elements.itemName.value : "",
        category: form.elements.category ? form.elements.category.value : DEFAULT_ITEM_CATEGORY,
        imageUrl: imageInput.value
      };
    }

    function refreshPreview() {
      var source = previewSource();
      var fallback = buildItemPlaceholderImage(source);
      previewImage.dataset.fallbackSrc = fallback;
      previewImage.src = getItemImageUrl(source);
      previewText.textContent = normalizeItemImageUrl(source.imageUrl) ? "Custom image" : "Generated image";
    }

    previewImage.addEventListener("error", function () {
      if (previewImage.src !== previewImage.dataset.fallbackSrc) {
        previewImage.src = previewImage.dataset.fallbackSrc;
      }
    });

    imageInput.addEventListener("input", refreshPreview);
    ["itemName", "category"].forEach(function (name) {
      if (form.elements[name]) {
        form.elements[name].addEventListener("input", refreshPreview);
      }
    });

    if (fileInput) {
      fileInput.addEventListener("change", function () {
        var file = fileInput.files && fileInput.files[0];
        if (!file) {
          return;
        }
        if (!/^image\//.test(file.type)) {
          alert("Please upload an image file.");
          fileInput.value = "";
          return;
        }
        var reader = new FileReader();
        reader.onload = function () {
          imageInput.value = reader.result;
          refreshPreview();
        };
        reader.onerror = function () {
          alert("Unable to read this image file.");
          fileInput.value = "";
        };
        reader.readAsDataURL(file);
      });
    }

    refreshPreview();
  }

  function setupSaleFormCalculations(form, existing) {
    var itemSelect = form.elements.itemId;
    var fields = ["quantity", "sellingRate", "labourCharge", "otherCharge", "discount", "cashReceived", "bankReceived"];

    function fillItem() {
      var item = findById(db.items, itemSelect.value);
      if (!item) {
        return;
      }
      var available = toNumber(item.currentQty);
      if (existing && existing.itemId === item.id) {
        available += toNumber(existing.quantity);
      }
      form.elements.brand.value = item.brand || "";
      form.elements.size.value = item.size || "";
      form.elements.category.value = item.category || "";
      form.elements.availableQty.value = round(available);
      if (!toNumber(form.elements.sellingRate.value)) {
        form.elements.sellingRate.value = item.sellingRate || 0;
      }
      if (!toNumber(form.elements.labourCharge.value)) {
        form.elements.labourCharge.value = item.labourCharge || 0;
      }
      calculate();
    }

    function calculate() {
      var item = findById(db.items, itemSelect.value);
      var total = calculateBillTotal(form.elements.quantity.value, form.elements.sellingRate.value, form.elements.labourCharge.value, form.elements.otherCharge.value, form.elements.discount.value);
      var cashReceived = toNumber(form.elements.cashReceived.value);
      var bankReceived = toNumber(form.elements.bankReceived.value);
      var received = cashReceived + bankReceived;
      var cost = toNumber(form.elements.quantity.value) * (item ? toNumber(item.purchaseRate) : 0);
      form.elements.totalAmount.value = round(total);
      form.elements.paymentReceived.value = round(received);
      form.elements.paymentMode.value = deriveSalePaymentMode(cashReceived, bankReceived, total - received);
      form.elements.balanceAmount.value = round(total - received);
      form.elements.profitAmount.value = round(total - cost);
    }

    itemSelect.addEventListener("change", fillItem);
    fields.forEach(function (name) {
      form.elements[name].addEventListener("input", calculate);
    });
    fillItem();
  }

  function setupReturnFormCalculations(form, existing) {
    var saleSelect = form.elements.saleId;
    var fields = ["quantity", "rate", "deduction", "cashRefund", "bankRefund"];

    function fillSale() {
      var sale = findById(db.sales, saleSelect.value);
      if (!sale) {
        return;
      }
      form.elements.customerName.value = sale.customerName || "";
      form.elements.itemName.value = sale.itemName || "";
      form.elements.brand.value = sale.brand || "";
      form.elements.size.value = sale.size || "";
      form.elements.category.value = sale.category || "";
      form.elements.availableReturnQty.value = round(getReturnableQty(sale.id, existing ? existing.id : ""));
      if (!toNumber(form.elements.rate.value) || !existing) {
        form.elements.rate.value = sale.sellingRate || 0;
      }
      calculate();
    }

    function calculate() {
      var total = calculateReturnTotal(form.elements.quantity.value, form.elements.rate.value, form.elements.deduction.value);
      var refund = toNumber(form.elements.cashRefund.value) + toNumber(form.elements.bankRefund.value);
      form.elements.totalAmount.value = round(total);
      form.elements.refundAmount.value = round(refund);
      form.elements.refundMode.value = deriveReturnRefundMode(form.elements.cashRefund.value, form.elements.bankRefund.value, total - refund);
      form.elements.balanceAdjustment.value = round(total - refund);
    }

    saleSelect.addEventListener("change", fillSale);
    fields.forEach(function (name) {
      form.elements[name].addEventListener("input", calculate);
    });
    fillSale();
  }

  function openForm(title, fields, onSubmit, options) {
    var backdrop = document.getElementById("modalBackdrop");
    var form = document.getElementById("modalForm");
    document.getElementById("modalTitle").textContent = title;
    form.innerHTML = "";

    fields.forEach(function (field) {
      var wrapper = document.createElement("div");
      wrapper.className = "form-field" + (field.full ? " full" : "");
      var label = document.createElement("label");
      label.htmlFor = "field-" + field.name;
      label.textContent = field.label;

      var control;
      if (field.type === "textarea") {
        control = document.createElement("textarea");
      } else if (field.type === "select") {
        control = document.createElement("select");
        (field.options || []).forEach(function (option) {
          var element = document.createElement("option");
          element.value = option.value;
          element.textContent = option.label;
          control.appendChild(element);
        });
      } else {
        control = document.createElement("input");
        control.type = field.type || "text";
      }

      control.id = "field-" + field.name;
      control.name = field.name;
      var initialValue = field.value === undefined || field.value === null ? "" : field.value;
      if (field.type === "select" && initialValue === "" && field.options && field.options.length) {
        initialValue = field.options[0].value;
      }
      control.value = initialValue;
      if (field.required) {
        control.required = true;
      }
      if (field.readonly) {
        control.readOnly = true;
      }
      if (field.min !== undefined) {
        control.min = field.min;
      }
      if (field.max !== undefined) {
        control.max = field.max;
      }
      if (field.step !== undefined) {
        control.step = field.step;
      }
      if (field.placeholder) {
        control.placeholder = field.placeholder;
      }
      if (field.accept) {
        control.accept = field.accept;
      }

      wrapper.appendChild(label);
      wrapper.appendChild(control);
      if (field.hint) {
        var hint = document.createElement("div");
        hint.className = "readonly-note";
        hint.textContent = field.hint;
        wrapper.appendChild(hint);
      }
      form.appendChild(wrapper);
    });

    var actions = document.createElement("div");
    actions.className = "form-actions";
    var cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary-btn";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", closeModal);
    var save = document.createElement("button");
    save.type = "submit";
    save.className = "primary-btn";
    save.textContent = "Save";
    actions.appendChild(cancel);
    actions.appendChild(save);
    form.appendChild(actions);

    form.onsubmit = function (event) {
      event.preventDefault();
      var values = {};
      fields.forEach(function (field) {
        values[field.name] = form.elements[field.name].value;
      });
      var result = onSubmit(values);
      if (result !== false) {
        closeModal();
      }
    };

    backdrop.classList.add("show");
    backdrop.setAttribute("aria-hidden", "false");
    if (options && typeof options.afterRender === "function") {
      options.afterRender(form);
    }
    var firstEditable = Array.prototype.slice.call(form.elements).find(function (element) {
      return !element.readOnly && element.type !== "submit" && element.type !== "button";
    });
    if (firstEditable) {
      firstEditable.focus();
    }
  }

  function closeModal() {
    var backdrop = document.getElementById("modalBackdrop");
    backdrop.classList.remove("show");
    backdrop.setAttribute("aria-hidden", "true");
    document.getElementById("modalForm").onsubmit = null;
  }

  function deleteItem(item) {
    var used = db.purchases.some(function (purchase) { return purchase.itemId === item.id; }) ||
      db.sales.some(function (sale) { return sale.itemId === item.id; }) ||
      db.customerReturns.some(function (customerReturn) { return customerReturn.itemId === item.id; });
    var message = used ? "This item has transaction history. Delete the item master record anyway?" : "Delete this item?";
    if (confirm(message)) {
      db.items = db.items.filter(function (row) { return row.id !== item.id; });
      recalculateAndSave();
    }
  }

  function deleteCustomer(customer) {
    var used = db.sales.some(function (sale) { return sale.customerId === customer.id; }) ||
      db.customerReturns.some(function (customerReturn) { return customerReturn.customerId === customer.id; }) ||
      db.customerPayments.some(function (payment) { return payment.customerId === customer.id; });
    var message = used ? "This customer has ledger history. Delete the customer master record anyway?" : "Delete this customer?";
    if (confirm(message)) {
      db.customers = db.customers.filter(function (row) { return row.id !== customer.id; });
      recalculateAndSave();
    }
  }

  function deleteSupplier(supplier) {
    var used = db.purchases.some(function (purchase) { return purchase.supplierId === supplier.id; }) ||
      db.supplierPayments.some(function (payment) { return payment.supplierId === supplier.id; });
    var message = used ? "This supplier has ledger history. Delete the supplier master record anyway?" : "Delete this supplier?";
    if (confirm(message)) {
      db.suppliers = db.suppliers.filter(function (row) { return row.id !== supplier.id; });
      recalculateAndSave();
    }
  }

  function deletePurchase(purchase) {
    if (!confirm("Delete this purchase? Stock and supplier ledger will be recalculated.")) {
      return;
    }
    var nextPurchases = db.purchases.filter(function (row) { return row.id !== purchase.id; });
    var stockError = validateStockState(nextPurchases, db.sales);
    if (stockError) {
      alert(stockError);
      return;
    }
    db.purchases = nextPurchases;
    recalculateAndSave();
  }

  function deleteSale(sale) {
    var hasReturn = db.customerReturns.some(function (customerReturn) { return customerReturn.saleId === sale.id; });
    if (hasReturn) {
      alert("This sale has customer return history. Delete the return first.");
      return;
    }
    if (confirm("Delete this sale? Stock and customer ledger will be recalculated.")) {
      db.sales = db.sales.filter(function (row) { return row.id !== sale.id; });
      recalculateAndSave();
    }
  }

  function deleteReturn(customerReturn) {
    if (confirm("Delete this customer return? Stock and customer ledger will be recalculated.")) {
      db.customerReturns = db.customerReturns.filter(function (row) { return row.id !== customerReturn.id; });
      recalculateAndSave();
    }
  }

  function deleteCustomerPayment(payment) {
    if (confirm("Delete this customer payment?")) {
      db.customerPayments = db.customerPayments.filter(function (row) { return row.id !== payment.id; });
      recalculateAndSave();
    }
  }

  function deleteSupplierPayment(payment) {
    if (confirm("Delete this supplier payment?")) {
      db.supplierPayments = db.supplierPayments.filter(function (row) { return row.id !== payment.id; });
      recalculateAndSave();
    }
  }

  function deleteExpense(expense) {
    if (confirm("Delete this expense?")) {
      db.expenses = db.expenses.filter(function (row) { return row.id !== expense.id; });
      recalculateAndSave();
    }
  }

  function buildReport(type, from, to) {
    var sales = db.sales.filter(function (row) { return inDateRange(row.date, from, to); });
    var returns = db.customerReturns.filter(function (row) { return inDateRange(row.date, from, to); });
    var purchases = db.purchases.filter(function (row) { return inDateRange(row.date, from, to); });
    var expenses = db.expenses.filter(function (row) { return inDateRange(row.date, from, to); });

    if (type === "salesReturnReport") {
      return {
        title: "Sales return report",
        columns: getReturnColumns(),
        rows: returns.slice().sort(newestFirst),
        summary: [["Returns", returns.length], ["Return amount", formatMoney(sum(returns, "totalAmount"))], ["Refunded", formatMoney(sum(returns, "refundAmount"))], ["Balance adjusted", formatMoney(sum(returns, "balanceAdjustment"))]]
      };
    }

    if (type === "monthlySales") {
      return aggregateReport("Monthly sales", sales, function (sale) { return (sale.date || "").slice(0, 7); }, [
        { key: "period", label: "Month" },
        { key: "count", label: "Invoices" },
        { key: "quantity", label: "Qty", render: numberCell },
        { key: "total", label: "Sales", render: moneyCell },
        { key: "received", label: "Received", render: moneyCell },
        { key: "balance", label: "Balance", render: moneyCell },
        { key: "profit", label: "Profit", render: moneyCell }
      ]);
    }

    if (type === "itemWiseSales") {
      return aggregateReport("Item-wise sales", sales, function (sale) { return sale.itemName || sale.itemId; }, [
        { key: "period", label: "Item" },
        { key: "count", label: "Invoices" },
        { key: "quantity", label: "Qty", render: numberCell },
        { key: "total", label: "Sales", render: moneyCell },
        { key: "received", label: "Received", render: moneyCell },
        { key: "balance", label: "Balance", render: moneyCell },
        { key: "profit", label: "Profit", render: moneyCell }
      ]);
    }

    if (type === "customerWiseSales") {
      return aggregateReport("Customer-wise sales", sales, function (sale) { return sale.customerName || sale.customerId; }, [
        { key: "period", label: "Customer" },
        { key: "count", label: "Invoices" },
        { key: "quantity", label: "Qty", render: numberCell },
        { key: "total", label: "Sales", render: moneyCell },
        { key: "received", label: "Received", render: moneyCell },
        { key: "balance", label: "Balance", render: moneyCell },
        { key: "profit", label: "Profit", render: moneyCell }
      ]);
    }

    if (type === "purchaseReport") {
      return {
        title: "Purchase report",
        columns: getPurchaseColumns(),
        rows: purchases.slice().sort(newestFirst),
        summary: reportSummary(purchases, "totalAmount", "Purchases")
      };
    }

    if (type === "supplierWisePurchase") {
      return aggregatePurchaseReport("Supplier-wise purchase", purchases, function (purchase) { return purchase.supplierName || purchase.supplierId; });
    }

    if (type === "stockReport") {
      return {
        title: "Stock report",
        columns: getItemColumns(),
        rows: db.items.slice(),
        summary: [
          ["Items", db.items.length],
          ["Stock value", formatMoney(sum(db.items, function (item) { return toNumber(item.currentQty) * toNumber(item.purchaseRate); }))],
          ["Low stock", getLowStockItems().length],
          ["Quantity", formatNumber(sum(db.items, "currentQty"))]
        ]
      };
    }

    if (type === "lowStockReport") {
      return {
        title: "Low stock report",
        columns: getItemColumns(),
        rows: getLowStockItems(),
        summary: [["Low stock items", getLowStockItems().length], ["Limit", LOW_STOCK_LIMIT]]
      };
    }

    if (type === "profitLossReport") {
      return buildProfitLossReport(sales, returns, expenses);
    }

    if (type === "customerOutstanding") {
      var customerRows = db.customers.filter(function (customer) { return toNumber(customer.currentBalance) !== 0; });
      return {
        title: "Customer outstanding",
        columns: getCustomerColumns(),
        rows: customerRows,
        summary: [["Parties", customerRows.length], ["Outstanding", formatMoney(sum(customerRows, "currentBalance"))]]
      };
    }

    if (type === "supplierOutstanding") {
      var supplierRows = db.suppliers.filter(function (supplier) { return toNumber(supplier.currentBalance) !== 0; });
      return {
        title: "Supplier outstanding",
        columns: getSupplierColumns(),
        rows: supplierRows,
        summary: [["Parties", supplierRows.length], ["Outstanding", formatMoney(sum(supplierRows, "currentBalance"))]]
      };
    }

    if (type === "dailyCashReport") {
      return buildCashReport(from, to, ["Cash"], "Daily cash report");
    }

    if (type === "onlinePaymentReport") {
      return buildCashReport(from, to, ["Online", "Bank", "UPI"], "Online payment report");
    }

    if (type === "expenseReport") {
      return {
        title: "Expense report",
        columns: getExpenseColumns(),
        rows: expenses.slice().sort(newestFirst),
        summary: reportSummary(expenses, "amount", "Expenses")
      };
    }

    if (type === "ledgerReport") {
      var ledgerRows = db.customerLedger.map(function (row) {
        return Object.assign({ partyType: "Customer", partyName: row.customerName, number: row.billNumber }, row);
      }).concat(db.supplierLedger.map(function (row) {
        return Object.assign({ partyType: "Supplier", partyName: row.supplierName, number: row.invoiceNumber }, row);
      })).filter(function (row) {
        return inDateRange(row.date, from, to);
      }).sort(compareEvents);
      return {
        title: "Ledger report",
        columns: [
          { key: "date", label: "Date" },
          { key: "partyType", label: "Party type" },
          { key: "partyName", label: "Party" },
          { key: "type", label: "Type" },
          { key: "number", label: "Number" },
          { key: "itemName", label: "Item" },
          { key: "brand", label: "Brand" },
          { key: "size", label: "Size" },
          { key: "quantity", label: "Qty", render: numberCell },
          { key: "debit", label: "Debit", render: moneyCell },
          { key: "credit", label: "Credit", render: moneyCell },
          { key: "cashAmount", label: "Cash", render: moneyCell },
          { key: "bankAmount", label: "Bank / Online", render: moneyCell },
          { key: "runningBalance", label: "Running", render: moneyCell },
          { key: "paymentMode", label: "Mode" },
          { key: "remarks", label: "Remarks" }
        ],
        rows: ledgerRows,
        summary: [["Entries", ledgerRows.length], ["Debit", formatMoney(sum(ledgerRows, "debit"))], ["Credit", formatMoney(sum(ledgerRows, "credit"))], ["Cash", formatMoney(sum(ledgerRows, "cashAmount"))], ["Bank / Online", formatMoney(sum(ledgerRows, "bankAmount"))]]
      };
    }

    return {
      title: "Daily sales",
      columns: getSaleColumns(),
      rows: sales.slice().sort(newestFirst),
      summary: reportSummary(sales, "totalAmount", "Sales").concat([
        ["Returns", formatMoney(sum(returns, "totalAmount"))],
        ["Net sales", formatMoney(sum(sales, "totalAmount") - sum(returns, "totalAmount"))],
        ["Received", formatMoney(sum(sales, "paymentReceived"))],
        ["Profit", formatMoney(sum(sales, "profitAmount") - sum(returns, "profitImpact"))]
      ])
    };
  }

  function aggregateReport(title, sales, keyGetter, columns) {
    var map = {};
    sales.forEach(function (sale) {
      var key = keyGetter(sale) || "Unassigned";
      if (!map[key]) {
        map[key] = { period: key, count: 0, quantity: 0, total: 0, received: 0, balance: 0, profit: 0 };
      }
      map[key].count += 1;
      map[key].quantity += toNumber(sale.quantity);
      map[key].total += toNumber(sale.totalAmount);
      map[key].received += toNumber(sale.paymentReceived);
      map[key].balance += toNumber(sale.balanceAmount);
      map[key].profit += toNumber(sale.profitAmount);
    });
    var rows = Object.keys(map).sort().map(function (key) { return map[key]; });
    return {
      title: title,
      columns: columns,
      rows: rows,
      summary: [["Rows", rows.length], ["Sales", formatMoney(sum(rows, "total"))], ["Received", formatMoney(sum(rows, "received"))], ["Profit", formatMoney(sum(rows, "profit"))]]
    };
  }

  function aggregatePurchaseReport(title, purchases, keyGetter) {
    var map = {};
    purchases.forEach(function (purchase) {
      var key = keyGetter(purchase) || "Unassigned";
      if (!map[key]) {
        map[key] = { supplier: key, count: 0, quantity: 0, total: 0, paid: 0, balance: 0 };
      }
      map[key].count += 1;
      map[key].quantity += toNumber(purchase.quantity);
      map[key].total += toNumber(purchase.totalAmount);
      map[key].paid += toNumber(purchase.paidAmount);
      map[key].balance += toNumber(purchase.balanceAmount);
    });
    var rows = Object.keys(map).sort().map(function (key) { return map[key]; });
    return {
      title: title,
      columns: [
        { key: "supplier", label: "Supplier" },
        { key: "count", label: "Bills" },
        { key: "quantity", label: "Qty", render: numberCell },
        { key: "total", label: "Purchases", render: moneyCell },
        { key: "paid", label: "Paid", render: moneyCell },
        { key: "balance", label: "Balance", render: moneyCell }
      ],
      rows: rows,
      summary: [["Suppliers", rows.length], ["Purchases", formatMoney(sum(rows, "total"))], ["Paid", formatMoney(sum(rows, "paid"))], ["Balance", formatMoney(sum(rows, "balance"))]]
    };
  }

  function buildProfitLossReport(sales, returns, expenses) {
    var map = {};
    sales.forEach(function (sale) {
      var date = sale.date || today();
      if (!map[date]) {
        map[date] = { date: date, sales: 0, returns: 0, netSales: 0, cost: 0, grossProfit: 0, expenses: 0, netProfit: 0 };
      }
      map[date].sales += toNumber(sale.totalAmount);
      map[date].cost += toNumber(sale.costAmount);
      map[date].grossProfit += toNumber(sale.profitAmount);
    });
    returns.forEach(function (customerReturn) {
      var date = customerReturn.date || today();
      if (!map[date]) {
        map[date] = { date: date, sales: 0, returns: 0, netSales: 0, cost: 0, grossProfit: 0, expenses: 0, netProfit: 0 };
      }
      map[date].returns += toNumber(customerReturn.totalAmount);
      map[date].cost -= toNumber(customerReturn.costAmount);
      map[date].grossProfit -= toNumber(customerReturn.profitImpact);
    });
    expenses.forEach(function (expense) {
      var date = expense.date || today();
      if (!map[date]) {
        map[date] = { date: date, sales: 0, returns: 0, netSales: 0, cost: 0, grossProfit: 0, expenses: 0, netProfit: 0 };
      }
      map[date].expenses += toNumber(expense.amount);
    });
    var rows = Object.keys(map).sort().map(function (date) {
      map[date].netSales = map[date].sales - map[date].returns;
      map[date].netProfit = map[date].grossProfit - map[date].expenses;
      return map[date];
    });
    return {
      title: "Profit/loss report",
      columns: [
        { key: "date", label: "Date" },
        { key: "sales", label: "Sales", render: moneyCell },
        { key: "returns", label: "Returns", render: moneyCell },
        { key: "netSales", label: "Net sales", render: moneyCell },
        { key: "cost", label: "Purchase cost", render: moneyCell },
        { key: "grossProfit", label: "Gross profit", render: moneyCell },
        { key: "expenses", label: "Expenses", render: moneyCell },
        { key: "netProfit", label: "Net profit", render: moneyCell }
      ],
      rows: rows,
      summary: [["Sales", formatMoney(sum(rows, "sales"))], ["Returns", formatMoney(sum(rows, "returns"))], ["Net sales", formatMoney(sum(rows, "netSales"))], ["Cost", formatMoney(sum(rows, "cost"))], ["Expenses", formatMoney(sum(rows, "expenses"))], ["Net profit", formatMoney(sum(rows, "netProfit"))]]
    };
  }

  function buildCashReport(from, to, modes, title) {
    var rows = [];
    db.sales.forEach(function (sale) {
      if (!inDateRange(sale.date, from, to)) {
        return;
      }
      var cashReceived = getSaleCashReceived(sale);
      var bankReceived = getSaleBankReceived(sale);
      if (modes.indexOf("Cash") !== -1 && cashReceived > 0) {
        rows.push({ date: sale.date, source: "Sale", party: sale.customerName, number: sale.id, mode: "Cash", inflow: cashReceived, outflow: 0, remarks: sale.remarks || "" });
      }
      if (hasBankMode(modes) && bankReceived > 0) {
        rows.push({ date: sale.date, source: "Sale", party: sale.customerName, number: sale.id, mode: "Bank / Online", inflow: bankReceived, outflow: 0, remarks: sale.remarks || "" });
      }
    });
    db.customerPayments.forEach(function (payment) {
      if (inDateRange(payment.date, from, to) && modes.indexOf(payment.paymentMode) !== -1) {
        rows.push({ date: payment.date, source: "Customer payment", party: payment.customerName, number: payment.referenceNo || payment.id, mode: payment.paymentMode, inflow: toNumber(payment.amount), outflow: 0, remarks: payment.remarks || "" });
      }
    });
    db.customerReturns.forEach(function (customerReturn) {
      if (!inDateRange(customerReturn.date, from, to)) {
        return;
      }
      if (modes.indexOf("Cash") !== -1 && toNumber(customerReturn.cashRefund) > 0) {
        rows.push({ date: customerReturn.date, source: "Customer refund", party: customerReturn.customerName, number: customerReturn.id, mode: "Cash", inflow: 0, outflow: toNumber(customerReturn.cashRefund), remarks: customerReturn.remarks || "" });
      }
      if (hasBankMode(modes) && toNumber(customerReturn.bankRefund) > 0) {
        rows.push({ date: customerReturn.date, source: "Customer refund", party: customerReturn.customerName, number: customerReturn.id, mode: "Bank / Online", inflow: 0, outflow: toNumber(customerReturn.bankRefund), remarks: customerReturn.remarks || "" });
      }
    });
    db.purchases.forEach(function (purchase) {
      if (inDateRange(purchase.date, from, to) && modes.indexOf(purchase.paymentMode) !== -1 && toNumber(purchase.paidAmount) > 0) {
        rows.push({ date: purchase.date, source: "Purchase", party: purchase.supplierName, number: purchase.invoiceNo || purchase.id, mode: purchase.paymentMode, inflow: 0, outflow: toNumber(purchase.paidAmount), remarks: purchase.remarks || "" });
      }
    });
    db.supplierPayments.forEach(function (payment) {
      if (inDateRange(payment.date, from, to) && modes.indexOf(payment.paymentMode) !== -1) {
        rows.push({ date: payment.date, source: "Supplier payment", party: payment.supplierName, number: payment.referenceNo || payment.id, mode: payment.paymentMode, inflow: 0, outflow: toNumber(payment.amount), remarks: payment.remarks || "" });
      }
    });
    db.expenses.forEach(function (expense) {
      if (inDateRange(expense.date, from, to) && modes.indexOf(expense.paymentMode) !== -1) {
        rows.push({ date: expense.date, source: "Expense", party: expense.paidTo, number: expense.id, mode: expense.paymentMode, inflow: 0, outflow: toNumber(expense.amount), remarks: expense.description || "" });
      }
    });
    rows.sort(compareEvents);
    return {
      title: title,
      columns: [
        { key: "date", label: "Date" },
        { key: "source", label: "Source" },
        { key: "party", label: "Party" },
        { key: "number", label: "Number" },
        { key: "mode", label: "Mode" },
        { key: "inflow", label: "In", render: moneyCell },
        { key: "outflow", label: "Out", render: moneyCell },
        { key: "remarks", label: "Remarks" }
      ],
      rows: rows,
      summary: [["Entries", rows.length], ["In", formatMoney(sum(rows, "inflow"))], ["Out", formatMoney(sum(rows, "outflow"))], ["Balance", formatMoney(sum(rows, "inflow") - sum(rows, "outflow"))]]
    };
  }

  function renderTable(containerId, columns, rows, actionsFactory, emptyText) {
    var container = document.getElementById(containerId);
    if (!container) {
      return;
    }
    container.innerHTML = "";
    if (!rows || !rows.length) {
      container.innerHTML = "<div class=\"empty-state\">" + escapeHtml(emptyText || "No data") + "</div>";
      return;
    }

    var wrap = document.createElement("div");
    wrap.className = "table-wrap";
    var table = document.createElement("table");
    var thead = document.createElement("thead");
    var headerRow = document.createElement("tr");
    columns.forEach(function (column) {
      var th = document.createElement("th");
      th.textContent = column.label;
      headerRow.appendChild(th);
    });
    if (actionsFactory) {
      var actionHeader = document.createElement("th");
      actionHeader.textContent = "Actions";
      headerRow.appendChild(actionHeader);
    }
    thead.appendChild(headerRow);
    table.appendChild(thead);

    var tbody = document.createElement("tbody");
    rows.forEach(function (row) {
      var tr = document.createElement("tr");
      columns.forEach(function (column) {
        var td = document.createElement("td");
        var value = column.render ? column.render(row, column.key) : row[column.key];
        if (column.html) {
          td.innerHTML = value;
        } else {
          td.textContent = value === undefined || value === null ? "" : value;
        }
        tr.appendChild(td);
      });
      if (actionsFactory) {
        var actionTd = document.createElement("td");
        var group = document.createElement("div");
        group.className = "row-actions";
        actionsFactory(row).forEach(function (action) {
          var button = document.createElement("button");
          button.type = "button";
          button.className = "secondary-btn table-action " + (action.className || "");
          button.textContent = action.label;
          button.addEventListener("click", action.onClick);
          group.appendChild(button);
        });
        actionTd.appendChild(group);
        tr.appendChild(actionTd);
      }
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    wrap.querySelectorAll("[data-fallback-src]").forEach(function (image) {
      image.addEventListener("error", function () {
        if (image.src !== image.dataset.fallbackSrc) {
          image.src = image.dataset.fallbackSrc;
        }
      });
    });
    container.appendChild(wrap);
  }

  function getItemColumns() {
    return [
      { key: "imageUrl", label: "Image", html: true, render: itemImageCell, csv: function (row) { return getItemImageUrl(row); } },
      { key: "id", label: "Item ID" },
      { key: "itemName", label: "Item name" },
      { key: "brand", label: "Brand" },
      { key: "size", label: "Size" },
      { key: "category", label: "Category" },
      { key: "unit", label: "Unit" },
      { key: "openingQty", label: "Opening qty", render: numberCell },
      { key: "currentQty", label: "Current qty", render: function (row) { return formatNumber(row.currentQty); } },
      { key: "purchaseRate", label: "Purchase rate", render: moneyCell },
      { key: "sellingRate", label: "Selling rate", render: moneyCell },
      { key: "labourCharge", label: "Labour", render: moneyCell },
      { key: "remarks", label: "Remarks" },
      { key: "status", label: "Status", html: true, render: function (row) {
        return toNumber(row.currentQty) <= LOW_STOCK_LIMIT ? "<span class=\"badge danger\">Low</span>" : "<span class=\"badge good\">OK</span>";
      } }
    ];
  }

  function getCustomerColumns() {
    return [
      { key: "id", label: "Customer ID" },
      { key: "customerName", label: "Customer name" },
      { key: "mobile", label: "Mobile" },
      { key: "address", label: "Address" },
      { key: "openingBalance", label: "Opening", render: moneyCell },
      { key: "currentBalance", label: "Current", render: moneyCell },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function getSupplierColumns() {
    return [
      { key: "id", label: "Supplier ID" },
      { key: "supplierName", label: "Supplier name" },
      { key: "mobile", label: "Mobile" },
      { key: "address", label: "Address" },
      { key: "openingBalance", label: "Opening", render: moneyCell },
      { key: "currentBalance", label: "Current", render: moneyCell },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function getPurchaseColumns() {
    return [
      { key: "id", label: "Purchase ID" },
      { key: "date", label: "Date" },
      { key: "supplierName", label: "Supplier" },
      { key: "invoiceNo", label: "Invoice" },
      { key: "itemName", label: "Item" },
      { key: "brand", label: "Brand" },
      { key: "size", label: "Size" },
      { key: "category", label: "Category" },
      { key: "quantity", label: "Qty", render: numberCell },
      { key: "rate", label: "Rate", render: moneyCell },
      { key: "labourCharge", label: "Labour", render: moneyCell },
      { key: "otherCharge", label: "Other", render: moneyCell },
      { key: "discount", label: "Discount", render: moneyCell },
      { key: "totalAmount", label: "Total", render: moneyCell },
      { key: "paidAmount", label: "Paid", render: moneyCell },
      { key: "paymentMode", label: "Mode" },
      { key: "balanceAmount", label: "Balance", render: moneyCell },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function getSaleColumns() {
    return [
      { key: "id", label: "Sale ID" },
      { key: "date", label: "Date" },
      { key: "customerName", label: "Customer" },
      { key: "itemName", label: "Item" },
      { key: "brand", label: "Brand" },
      { key: "size", label: "Size" },
      { key: "category", label: "Category" },
      { key: "quantity", label: "Qty", render: numberCell },
      { key: "sellingRate", label: "Rate", render: moneyCell },
      { key: "labourCharge", label: "Labour", render: moneyCell },
      { key: "otherCharge", label: "Other", render: moneyCell },
      { key: "discount", label: "Discount", render: moneyCell },
      { key: "totalAmount", label: "Total", render: moneyCell },
      { key: "cashReceived", label: "Cash", render: moneyCell },
      { key: "bankReceived", label: "Bank / online", render: moneyCell },
      { key: "paymentReceived", label: "Received", render: moneyCell },
      { key: "paymentMode", label: "Mode" },
      { key: "balanceAmount", label: "Balance", render: moneyCell },
      { key: "profitAmount", label: "Profit", render: moneyCell },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function getReturnColumns() {
    return [
      { key: "id", label: "Return ID" },
      { key: "date", label: "Date" },
      { key: "saleId", label: "Sale ID" },
      { key: "customerName", label: "Customer" },
      { key: "itemName", label: "Item" },
      { key: "brand", label: "Brand" },
      { key: "size", label: "Size" },
      { key: "category", label: "Category" },
      { key: "quantity", label: "Qty returned", render: numberCell },
      { key: "rate", label: "Rate", render: moneyCell },
      { key: "deduction", label: "Deduction", render: moneyCell },
      { key: "totalAmount", label: "Return amount", render: moneyCell },
      { key: "cashRefund", label: "Cash refund", render: moneyCell },
      { key: "bankRefund", label: "Bank refund", render: moneyCell },
      { key: "refundAmount", label: "Refunded", render: moneyCell },
      { key: "balanceAdjustment", label: "Balance adjusted", render: moneyCell },
      { key: "refundMode", label: "Mode" },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function getCustomerPaymentColumns() {
    return [
      { key: "id", label: "Payment ID" },
      { key: "date", label: "Date" },
      { key: "customerName", label: "Customer" },
      { key: "amount", label: "Amount", render: moneyCell },
      { key: "paymentMode", label: "Mode" },
      { key: "referenceNo", label: "Reference" },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function getSupplierPaymentColumns() {
    return [
      { key: "id", label: "Payment ID" },
      { key: "date", label: "Date" },
      { key: "supplierName", label: "Supplier" },
      { key: "amount", label: "Amount", render: moneyCell },
      { key: "paymentMode", label: "Mode" },
      { key: "referenceNo", label: "Reference" },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function getExpenseColumns() {
    return [
      { key: "id", label: "Expense ID" },
      { key: "date", label: "Date" },
      { key: "category", label: "Category" },
      { key: "description", label: "Description" },
      { key: "amount", label: "Amount", render: moneyCell },
      { key: "paymentMode", label: "Mode" },
      { key: "paidTo", label: "Paid to" },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function getLedgerColumns(type) {
    if (type === "supplier") {
      return [
        { key: "date", label: "Date" },
        { key: "supplierName", label: "Supplier" },
        { key: "type", label: "Type" },
        { key: "invoiceNumber", label: "Invoice" },
        { key: "itemName", label: "Item" },
        { key: "brand", label: "Brand" },
        { key: "size", label: "Size" },
        { key: "quantity", label: "Qty", render: numberCell },
        { key: "debit", label: "Debit", render: moneyCell },
        { key: "credit", label: "Credit", render: moneyCell },
        { key: "cashAmount", label: "Cash paid", render: moneyCell },
        { key: "bankAmount", label: "Bank paid", render: moneyCell },
        { key: "runningBalance", label: "Running", render: moneyCell },
        { key: "paymentMode", label: "Mode" },
        { key: "remarks", label: "Remarks" }
      ];
    }
    return [
      { key: "date", label: "Date" },
      { key: "customerName", label: "Customer" },
      { key: "type", label: "Type" },
      { key: "billNumber", label: "Bill" },
      { key: "itemName", label: "Item" },
      { key: "brand", label: "Brand" },
      { key: "size", label: "Size" },
      { key: "quantity", label: "Qty", render: numberCell },
      { key: "debit", label: "Debit", render: moneyCell },
      { key: "credit", label: "Credit", render: moneyCell },
      { key: "cashAmount", label: "Cash received", render: moneyCell },
      { key: "bankAmount", label: "Bank received", render: moneyCell },
      { key: "runningBalance", label: "Running", render: moneyCell },
      { key: "paymentMode", label: "Mode" },
      { key: "remarks", label: "Remarks" }
    ];
  }

  function openLedgerFor(type, id) {
    switchView("ledgers");
    document.getElementById("ledgerType").value = type;
    renderLedgers();
    document.getElementById("ledgerParty").value = id;
    renderLedgers();
  }

  function printCurrentLedger() {
    var type = getValue("ledgerType") || "customer";
    var rows = type === "customer" ? db.customerLedger : db.supplierLedger;
    var partyId = getValue("ledgerParty");
    rows = rows.filter(function (row) {
      return !partyId || row.customerId === partyId || row.supplierId === partyId;
    });
    printTable(type === "customer" ? "Customer ledger" : "Supplier ledger", getLedgerColumns(type), rows, buildSummaryHtml(buildLedgerSummary(type, partyId, rows)));
  }

  function exportCurrentLedger() {
    var type = getValue("ledgerType") || "customer";
    var rows = type === "customer" ? db.customerLedger : db.supplierLedger;
    var partyId = getValue("ledgerParty");
    rows = rows.filter(function (row) {
      return !partyId || row.customerId === partyId || row.supplierId === partyId;
    });
    exportCsv(type + "-ledger.csv", rows, getLedgerColumns(type));
  }

  function printInvoice(sale) {
    normalizeSalePayment(sale);
    var customer = findById(db.customers, sale.customerId) || {};
    var html = "<section class=\"invoice-print\">" +
      "<h1>Sales Invoice</h1>" +
      "<p><strong>Invoice:</strong> " + escapeHtml(sale.id) + " &nbsp; <strong>Date:</strong> " + escapeHtml(sale.date) + "</p>" +
      "<p><strong>Customer:</strong> " + escapeHtml(sale.customerName) + " &nbsp; <strong>Mobile:</strong> " + escapeHtml(customer.mobile || "") + "</p>" +
      "<p><strong>Address:</strong> " + escapeHtml(customer.address || "") + "</p>" +
      "<table><thead><tr><th>Item</th><th>Brand</th><th>Size</th><th>Category</th><th>Qty</th><th>Rate</th><th>Labour</th><th>Other</th><th>Discount</th><th>Total</th></tr></thead><tbody>" +
      "<tr><td>" + escapeHtml(sale.itemName) + "</td><td>" + escapeHtml(sale.brand) + "</td><td>" + escapeHtml(sale.size) + "</td><td>" + escapeHtml(sale.category) + "</td><td>" + formatNumber(sale.quantity) + "</td><td>" + formatMoney(sale.sellingRate) + "</td><td>" + formatMoney(sale.labourCharge) + "</td><td>" + formatMoney(sale.otherCharge) + "</td><td>" + formatMoney(sale.discount) + "</td><td>" + formatMoney(sale.totalAmount) + "</td></tr>" +
      "</tbody></table>" +
      "<h2>Total: " + formatMoney(sale.totalAmount) + "</h2>" +
      "<p><strong>Cash:</strong> " + formatMoney(sale.cashReceived) + " &nbsp; <strong>Bank / Online:</strong> " + formatMoney(sale.bankReceived) + " &nbsp; <strong>Received:</strong> " + formatMoney(sale.paymentReceived) + "</p>" +
      "<p><strong>Mode:</strong> " + escapeHtml(sale.paymentMode) + " &nbsp; <strong>Balance:</strong> " + formatMoney(sale.balanceAmount) + "</p>" +
      "<p><strong>Remarks:</strong> " + escapeHtml(sale.remarks || "") + "</p>" +
      "</section>";
    document.getElementById("printArea").innerHTML = html;
    window.print();
  }

  function printTable(title, columns, rows, summaryHtml) {
    var html = "<h1>" + escapeHtml(title) + "</h1>" + (summaryHtml || "") + "<table><thead><tr>";
    columns.forEach(function (column) {
      html += "<th>" + escapeHtml(column.label) + "</th>";
    });
    html += "</tr></thead><tbody>";
    rows.forEach(function (row) {
      html += "<tr>";
      columns.forEach(function (column) {
        var value = column.render ? column.render(row, column.key) : row[column.key];
        html += "<td>" + escapeHtml(stripHtml(value)) + "</td>";
      });
      html += "</tr>";
    });
    html += "</tbody></table>";
    document.getElementById("printArea").innerHTML = html;
    window.print();
  }

  function exportJsonBackup() {
    recalculateDerivedData();
    var backup = {
      app: "SB ENTERPRISE",
      version: 1,
      exportedAt: new Date().toISOString()
    };
    Object.keys(STORAGE_KEYS).forEach(function (key) {
      backup[STORAGE_KEYS[key]] = db[key] || [];
    });
    downloadFile("inventory-backup-" + today() + ".json", JSON.stringify(backup, null, 2), "application/json");
  }

  function importJsonBackup(event) {
    var file = event.target.files[0];
    if (!file) {
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var payload = JSON.parse(reader.result);
        if (!confirm("Import this backup? Existing browser data will be replaced.")) {
          event.target.value = "";
          return;
        }
        Object.keys(STORAGE_KEYS).forEach(function (key) {
          var exact = payload[STORAGE_KEYS[key]];
          var friendly = payload[key];
          db[key] = Array.isArray(exact) ? exact : (Array.isArray(friendly) ? friendly : []);
        });
        recalculateAndSave();
        alert("Backup imported successfully.");
      } catch (error) {
        alert("Invalid JSON backup file.");
      }
      event.target.value = "";
    };
    reader.readAsText(file);
  }

  function importCsvFromUrl() {
    var url = getValue("csvImportUrl").trim();
    if (!url) {
      setCsvImportStatus("Enter a CSV URL.");
      return;
    }
    setCsvImportStatus("Loading CSV...");
    fetch(url).then(function (response) {
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      return response.text();
    }).then(function (text) {
      importCsvText(text);
    }).catch(function (error) {
      setCsvImportStatus("CSV URL import failed: " + error.message);
    });
  }

  function importCsvFromFile(event) {
    var file = event.target.files[0];
    if (!file) {
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      importCsvText(reader.result);
      event.target.value = "";
    };
    reader.onerror = function () {
      setCsvImportStatus("CSV file import failed.");
      event.target.value = "";
    };
    reader.readAsText(file);
  }

  function importCsvText(text) {
    if (!text || !text.trim()) {
      setCsvImportStatus("CSV is empty. The linked Google sheet currently returns no rows.");
      return;
    }
    var target = getValue("csvImportTable");
    var parsed = parseCsv(text.replace(/^\uFEFF/, ""));
    if (parsed.length < 2) {
      setCsvImportStatus("CSV needs a header row and at least one data row.");
      return;
    }
    var rows = csvObjects(parsed);
    var result = importRowsToTable(target, rows);
    recalculateAndSave();
    setCsvImportStatus("Imported " + result.imported + " row(s). Skipped " + result.skipped + ".");
  }

  function importRowsToTable(target, rows) {
    if (target === "customers") {
      return importCustomerCsvRows(rows);
    }
    if (target === "suppliers") {
      return importSupplierCsvRows(rows);
    }
    return importItemCsvRows(rows);
  }

  function importItemCsvRows(rows) {
    var result = { imported: 0, skipped: 0 };
    rows.forEach(function (row) {
      var name = pickCsv(row, ["itemname", "item", "product", "productname", "name", "material"]);
      if (!name) {
        result.skipped += 1;
        return;
      }
      var brand = pickCsv(row, ["brand", "company", "make"]);
      var size = pickCsv(row, ["size", "dimension"]);
      var id = pickCsv(row, ["itemid", "id", "sku", "code"]) || findExistingItemImportId(name, brand, size) || nextId("ITM", db.items);
      var openingQty = pickCsv(row, ["openingquantity", "openingqty", "openingstock", "currentquantity", "currentqty", "stock", "quantity", "qty"]);
      var record = {
        id: id,
        itemName: name,
        brand: brand,
        size: size,
        category: normalizeItemCategory(pickCsv(row, ["category", "type", "group"])),
        imageUrl: normalizeItemImageUrl(pickCsv(row, ["imageurl", "image", "photo", "photourl", "picture", "pictureurl"])),
        unit: pickCsv(row, ["unit", "uom"]),
        openingQty: toNumber(openingQty),
        currentQty: toNumber(openingQty),
        purchaseRate: toNumber(pickCsv(row, ["purchaserate", "purchaseprice", "cost", "costprice", "buyrate", "rate"])),
        sellingRate: toNumber(pickCsv(row, ["sellingrate", "sellingprice", "saleprice", "mrp", "price"])),
        labourCharge: toNumber(pickCsv(row, ["labourcharge", "laborcharge", "labour", "labor"])),
        remarks: pickCsv(row, ["remarks", "remark", "notes", "note"]),
        createdAt: existingCreatedAt(db.items, id),
        updatedAt: new Date().toISOString()
      };
      if (!record.imageUrl) {
        record.imageUrl = buildItemPlaceholderImage(record);
      }
      upsert(db.items, record);
      result.imported += 1;
    });
    return result;
  }

  function importCustomerCsvRows(rows) {
    var result = { imported: 0, skipped: 0 };
    rows.forEach(function (row) {
      var name = pickCsv(row, ["customername", "customer", "partyname", "party", "name"]);
      if (!name) {
        result.skipped += 1;
        return;
      }
      var mobile = pickCsv(row, ["mobile", "phone", "contact", "number"]);
      var id = pickCsv(row, ["customerid", "partyid", "id", "code"]) || findExistingPartyImportId(db.customers, "customerName", name, mobile) || nextId("CUS", db.customers);
      var opening = pickCsv(row, ["openingbalance", "currentbalance", "balance", "receivable"]);
      upsert(db.customers, {
        id: id,
        customerName: name,
        mobile: mobile,
        address: pickCsv(row, ["address", "location"]),
        openingBalance: toNumber(opening),
        currentBalance: toNumber(opening),
        remarks: pickCsv(row, ["remarks", "remark", "notes", "note"]),
        createdAt: existingCreatedAt(db.customers, id),
        createdAtDate: existingCreatedAtDate(db.customers, id),
        updatedAt: new Date().toISOString()
      });
      result.imported += 1;
    });
    return result;
  }

  function importSupplierCsvRows(rows) {
    var result = { imported: 0, skipped: 0 };
    rows.forEach(function (row) {
      var name = pickCsv(row, ["suppliername", "supplier", "wholesaler", "partyname", "party", "name"]);
      if (!name) {
        result.skipped += 1;
        return;
      }
      var mobile = pickCsv(row, ["mobile", "phone", "contact", "number"]);
      var id = pickCsv(row, ["supplierid", "partyid", "id", "code"]) || findExistingPartyImportId(db.suppliers, "supplierName", name, mobile) || nextId("SUP", db.suppliers);
      var opening = pickCsv(row, ["openingbalance", "currentbalance", "balance", "payable"]);
      upsert(db.suppliers, {
        id: id,
        supplierName: name,
        mobile: mobile,
        address: pickCsv(row, ["address", "location"]),
        openingBalance: toNumber(opening),
        currentBalance: toNumber(opening),
        remarks: pickCsv(row, ["remarks", "remark", "notes", "note"]),
        createdAt: existingCreatedAt(db.suppliers, id),
        createdAtDate: existingCreatedAtDate(db.suppliers, id),
        updatedAt: new Date().toISOString()
      });
      result.imported += 1;
    });
    return result;
  }

  function clearAllData() {
    if (!confirm("Clear all inventory and accounting data from this browser?")) {
      return;
    }
    if (!confirm("This cannot be undone unless you have a backup. Continue?")) {
      return;
    }
    Object.keys(STORAGE_KEYS).forEach(function (key) {
      db[key] = [];
      localStorage.removeItem(STORAGE_KEYS[key]);
    });
    recalculateAndSave();
  }

  function exportSelectedBackupCsv() {
    var key = getValue("backupCsvTable");
    var columnsMap = {
      items: getItemColumns(),
      customers: getCustomerColumns(),
      suppliers: getSupplierColumns(),
      purchases: getPurchaseColumns(),
      sales: getSaleColumns(),
      customerReturns: getReturnColumns(),
      customerPayments: getCustomerPaymentColumns(),
      supplierPayments: getSupplierPaymentColumns(),
      expenses: getExpenseColumns(),
      customerLedger: getLedgerColumns("customer"),
      supplierLedger: getLedgerColumns("supplier"),
      stockMovements: [
        { key: "id", label: "ID" },
        { key: "date", label: "Date" },
        { key: "type", label: "Type" },
        { key: "refId", label: "Reference" },
        { key: "itemName", label: "Item" },
        { key: "partyType", label: "Party type" },
        { key: "partyName", label: "Party" },
        { key: "quantityIn", label: "In", render: numberCell },
        { key: "quantityOut", label: "Out", render: numberCell },
        { key: "balanceAfter", label: "Balance", render: numberCell },
        { key: "rate", label: "Rate", render: moneyCell },
        { key: "remarks", label: "Remarks" }
      ]
    };
    exportCsv(key + ".csv", db[key] || [], columnsMap[key] || []);
  }

  function loadSheetSyncSettings() {
    var urlInput = document.getElementById("sheetSyncUrl");
    var autoInput = document.getElementById("autoSheetSync");
    if (urlInput) {
      urlInput.value = localStorage.getItem(SHEET_SYNC_URL_KEY) || DEFAULT_SHEET_SYNC_URL;
    }
    if (autoInput) {
      autoInput.checked = localStorage.getItem(SHEET_SYNC_AUTO_KEY) === "true";
    }
  }

  function saveSheetSyncSettings() {
    var url = getValue("sheetSyncUrl").trim();
    var auto = document.getElementById("autoSheetSync").checked;
    localStorage.setItem(SHEET_SYNC_URL_KEY, url);
    localStorage.setItem(SHEET_SYNC_AUTO_KEY, auto ? "true" : "false");
    setSheetSyncStatus(url ? "Sheet sync URL saved." : "Sheet sync URL cleared.");
  }

  function pullSheetDatabase() {
    var endpoint = getSheetSyncEndpoint();
    if (!endpoint) {
      setSheetSyncStatus("Paste and save the Apps Script Web App URL first.");
      return;
    }
    setSheetSyncStatus("Pulling data from Google Sheet...");
    fetch(addQuery(endpoint, "action=readAll&ts=" + Date.now())).then(function (response) {
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      return readJsonResponse(response);
    }).then(function (payload) {
      if (!payload || payload.ok === false) {
        throw new Error(payload && payload.error ? payload.error : "Invalid sheet response");
      }
      applySheetDatabase(payload.data || payload);
      setSheetSyncStatus("Pulled data from Google Sheet.");
    }).catch(function (error) {
      setSheetSyncStatus("Pull failed: " + error.message);
    });
  }

  function pushSheetDatabase() {
    var endpoint = getSheetSyncEndpoint();
    if (!endpoint) {
      setSheetSyncStatus("Paste and save the Apps Script Web App URL first.");
      return;
    }
    recalculateDerivedData();
    setSheetSyncStatus("Pushing local data to Google Sheet...");
    return fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "writeAll",
        data: sheetPayloadFromDb()
      })
    }).then(function (response) {
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      return readJsonResponse(response);
    }).then(function (payload) {
      if (!payload || payload.ok === false) {
        throw new Error(payload && payload.error ? payload.error : "Invalid sheet response");
      }
      setSheetSyncStatus("Pushed local data to Google Sheet.");
    }).catch(function (error) {
      setSheetSyncStatus("Push failed: " + error.message);
    });
  }

  function queueSheetAutoSync() {
    var autoInput = document.getElementById("autoSheetSync");
    if (suppressSheetSync || !autoInput || !autoInput.checked || !getSheetSyncEndpoint()) {
      return;
    }
    clearTimeout(sheetSyncTimer);
    sheetSyncTimer = setTimeout(function () {
      pushSheetDatabase();
    }, 800);
  }

  function sheetPayloadFromDb() {
    var payload = {};
    Object.keys(STORAGE_KEYS).forEach(function (key) {
      payload[STORAGE_KEYS[key]] = db[key] || [];
    });
    return payload;
  }

  function applySheetDatabase(payload) {
    suppressSheetSync = true;
    Object.keys(STORAGE_KEYS).forEach(function (key) {
      var exact = payload[STORAGE_KEYS[key]];
      var friendly = payload[key];
      db[key] = Array.isArray(exact) ? exact : (Array.isArray(friendly) ? friendly : []);
    });
    recalculateAndSave();
    suppressSheetSync = false;
  }

  function getSheetSyncEndpoint() {
    var inputValue = getValue("sheetSyncUrl").trim();
    return inputValue || localStorage.getItem(SHEET_SYNC_URL_KEY) || DEFAULT_SHEET_SYNC_URL;
  }

  function readJsonResponse(response) {
    return response.text().then(function (text) {
      var trimmed = text.trim();
      if (trimmed.indexOf("<!doctype html") === 0 || trimmed.indexOf("<html") === 0) {
        throw new Error("Apps Script returned a Google sign-in page. Deploy the Web App with access set to Anyone.");
      }
      try {
        return JSON.parse(trimmed);
      } catch (error) {
        throw new Error("Apps Script did not return valid JSON.");
      }
    });
  }

  function setSheetSyncStatus(message) {
    var element = document.getElementById("sheetSyncStatus");
    if (element) {
      element.textContent = message;
    }
  }

  function addQuery(url, query) {
    return url + (url.indexOf("?") === -1 ? "?" : "&") + query;
  }

  function exportCsv(filename, rows, columns) {
    var header = columns.map(function (column) { return column.label; });
    var lines = [header.map(csvEscape).join(",")];
    rows.forEach(function (row) {
      lines.push(columns.map(function (column) {
        var value = column.csv ? column.csv(row) : (column.render ? stripHtml(column.render(row, column.key)) : row[column.key]);
        return csvEscape(value);
      }).join(","));
    });
    downloadFile(filename, lines.join("\n"), "text/csv");
  }

  function parseCsv(text) {
    var rows = [];
    var row = [];
    var value = "";
    var inQuotes = false;

    for (var i = 0; i < text.length; i += 1) {
      var char = text[i];
      var next = text[i + 1];

      if (char === "\"") {
        if (inQuotes && next === "\"") {
          value += "\"";
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === "," && !inQuotes) {
        row.push(value);
        value = "";
      } else if ((char === "\n" || char === "\r") && !inQuotes) {
        if (char === "\r" && next === "\n") {
          i += 1;
        }
        row.push(value);
        if (row.some(function (cell) { return String(cell).trim() !== ""; })) {
          rows.push(row);
        }
        row = [];
        value = "";
      } else {
        value += char;
      }
    }

    row.push(value);
    if (row.some(function (cell) { return String(cell).trim() !== ""; })) {
      rows.push(row);
    }
    return rows;
  }

  function csvObjects(rows) {
    var headers = rows[0].map(function (header) {
      return normalizeCsvHeader(header);
    });
    return rows.slice(1).map(function (row) {
      var object = {};
      headers.forEach(function (header, index) {
        if (header) {
          object[header] = String(row[index] === undefined ? "" : row[index]).trim();
        }
      });
      return object;
    }).filter(function (row) {
      return Object.keys(row).some(function (key) {
        return row[key] !== "";
      });
    });
  }

  function normalizeCsvHeader(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function pickCsv(row, keys) {
    for (var i = 0; i < keys.length; i += 1) {
      var key = normalizeCsvHeader(keys[i]);
      if (row[key] !== undefined && row[key] !== "") {
        return row[key];
      }
    }
    return "";
  }

  function existingCreatedAt(rows, id) {
    var existing = findById(rows, id);
    return existing && existing.createdAt ? existing.createdAt : new Date().toISOString();
  }

  function existingCreatedAtDate(rows, id) {
    var existing = findById(rows, id);
    return existing && existing.createdAtDate ? existing.createdAtDate : today();
  }

  function findExistingItemImportId(name, brand, size) {
    var normalizedName = normalizeCsvHeader(name);
    var normalizedBrand = normalizeCsvHeader(brand);
    var normalizedSize = normalizeCsvHeader(size);
    var item = db.items.find(function (row) {
      return normalizeCsvHeader(row.itemName) === normalizedName &&
        normalizeCsvHeader(row.brand) === normalizedBrand &&
        normalizeCsvHeader(row.size) === normalizedSize;
    });
    return item ? item.id : "";
  }

  function findExistingPartyImportId(rows, nameKey, name, mobile) {
    var normalizedName = normalizeCsvHeader(name);
    var normalizedMobile = normalizeCsvHeader(mobile);
    var party = rows.find(function (row) {
      var nameMatches = normalizeCsvHeader(row[nameKey]) === normalizedName;
      var mobileMatches = normalizedMobile && normalizeCsvHeader(row.mobile) === normalizedMobile;
      return nameMatches || mobileMatches;
    });
    return party ? party.id : "";
  }

  function setCsvImportStatus(message) {
    var element = document.getElementById("csvImportStatus");
    if (element) {
      element.textContent = message;
    }
  }

  function downloadFile(filename, content, type) {
    var blob = new Blob([content], { type: type || "text/plain" });
    var url = URL.createObjectURL(blob);
    var anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  function validateStockState(purchases, sales, returns) {
    return validateStockStateForItems(db.items, purchases, sales, returns || db.customerReturns);
  }

  function validateStockStateForItems(items, purchases, sales, returns) {
    var balances = {};
    items.forEach(function (item) {
      balances[item.id] = toNumber(item.openingQty);
    });
    purchases.forEach(function (purchase) {
      if (balances[purchase.itemId] !== undefined) {
        balances[purchase.itemId] += toNumber(purchase.quantity);
      }
    });
    sales.forEach(function (sale) {
      if (balances[sale.itemId] !== undefined) {
        balances[sale.itemId] -= toNumber(sale.quantity);
      }
    });
    (returns || []).forEach(function (customerReturn) {
      if (balances[customerReturn.itemId] !== undefined) {
        balances[customerReturn.itemId] += toNumber(customerReturn.quantity);
      }
    });
    var item = items.find(function (row) {
      return balances[row.id] < -0.0001;
    });
    if (item) {
      return "Insufficient stock for " + item.itemName + ". Current calculation would become negative.";
    }
    return "";
  }

  function getReceivedTotal(date, modes) {
    var total = 0;
    db.sales.forEach(function (sale) {
      if (!date || sale.date === date) {
        if (modes.indexOf("Cash") !== -1) {
          total += getSaleCashReceived(sale);
        }
        if (hasBankMode(modes)) {
          total += getSaleBankReceived(sale);
        }
      }
    });
    db.customerPayments.forEach(function (payment) {
      if ((!date || payment.date === date) && modes.indexOf(payment.paymentMode) !== -1) {
        total += toNumber(payment.amount);
      }
    });
    return total;
  }

  function getPaidOutTotal(date, modes) {
    var total = 0;
    db.customerReturns.forEach(function (customerReturn) {
      if (!date || customerReturn.date === date) {
        if (modes.indexOf("Cash") !== -1) {
          total += toNumber(customerReturn.cashRefund);
        }
        if (hasBankMode(modes)) {
          total += toNumber(customerReturn.bankRefund);
        }
      }
    });
    db.purchases.forEach(function (purchase) {
      if ((!date || purchase.date === date) && modes.indexOf(purchase.paymentMode) !== -1) {
        total += toNumber(purchase.paidAmount);
      }
    });
    db.supplierPayments.forEach(function (payment) {
      if ((!date || payment.date === date) && modes.indexOf(payment.paymentMode) !== -1) {
        total += toNumber(payment.amount);
      }
    });
    db.expenses.forEach(function (expense) {
      if ((!date || expense.date === date) && modes.indexOf(expense.paymentMode) !== -1) {
        total += toNumber(expense.amount);
      }
    });
    return total;
  }

  function getDashboardPartyBalances() {
    var rows = [];
    db.customers.forEach(function (customer) {
      var balance = toNumber(customer.currentBalance);
      if (balance !== 0) {
        rows.push({
          partyType: "Customer",
          partyName: customer.customerName,
          balanceType: balance >= 0 ? "Receivable" : "Advance",
          balance: Math.abs(balance)
        });
      }
    });
    db.suppliers.forEach(function (supplier) {
      var balance = toNumber(supplier.currentBalance);
      if (balance !== 0) {
        rows.push({
          partyType: "Supplier",
          partyName: supplier.supplierName,
          balanceType: balance >= 0 ? "Payable" : "Advance",
          balance: Math.abs(balance)
        });
      }
    });
    return rows.sort(function (a, b) {
      return toNumber(b.balance) - toNumber(a.balance);
    }).slice(0, 10);
  }

  function getDashboardTopItems() {
    var map = {};
    db.sales.forEach(function (sale) {
      var key = sale.itemId || sale.itemName || "Unknown item";
      if (!map[key]) {
        map[key] = {
          itemName: sale.itemName || key,
          quantity: 0,
          sales: 0,
          profit: 0
        };
      }
      map[key].quantity += toNumber(sale.quantity);
      map[key].sales += toNumber(sale.totalAmount);
      map[key].profit += toNumber(sale.profitAmount);
    });
    db.customerReturns.forEach(function (customerReturn) {
      var key = customerReturn.itemId || customerReturn.itemName || "Unknown item";
      if (!map[key]) {
        map[key] = {
          itemName: customerReturn.itemName || key,
          quantity: 0,
          sales: 0,
          profit: 0
        };
      }
      map[key].quantity -= toNumber(customerReturn.quantity);
      map[key].sales -= toNumber(customerReturn.totalAmount);
      map[key].profit -= toNumber(customerReturn.profitImpact);
    });
    return Object.keys(map).map(function (key) {
      return map[key];
    }).filter(function (row) {
      return toNumber(row.quantity) !== 0 || toNumber(row.sales) !== 0;
    }).sort(function (a, b) {
      return toNumber(b.quantity) - toNumber(a.quantity);
    }).slice(0, 10);
  }

  function renderDashboardCharts() {
    renderLineChart("chartSalesTrend", getSalesTrendData(), {
      color: "#e12632",
      fill: "rgba(225,38,50,0.16)",
      valueFormatter: formatCompactMoney
    });
    renderDonutChart("chartPaymentSplit", getPaymentSplitData());
    renderBarChart("chartStockCategory", getStockCategoryData(), {
      color: "#6f7782",
      valueFormatter: formatCompactMoney
    });
    renderBarChart("chartPartyBalances", getPartyBalanceChartData(), {
      color: "#b80f1b",
      valueFormatter: formatCompactMoney
    });
  }

  function getSalesTrendData() {
    var days = [];
    var now = new Date();
    for (var i = 13; i >= 0; i -= 1) {
      var date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      days.push({
        label: dateLabel(date),
        date: localDateString(date),
        value: 0
      });
    }
    db.sales.forEach(function (sale) {
      var day = days.find(function (entry) {
        return entry.date === sale.date;
      });
      if (day) {
        day.value += toNumber(sale.totalAmount);
      }
    });
    db.customerReturns.forEach(function (customerReturn) {
      var day = days.find(function (entry) {
        return entry.date === customerReturn.date;
      });
      if (day) {
        day.value -= toNumber(customerReturn.totalAmount);
      }
    });
    return days;
  }

  function getPaymentSplitData() {
    var cash = sum(db.sales, function (sale) { return getSaleCashReceived(sale); }) +
      sum(db.customerPayments, function (payment) { return paymentCashAmount(payment.amount, payment.paymentMode); });
    var bank = sum(db.sales, function (sale) { return getSaleBankReceived(sale); }) +
      sum(db.customerPayments, function (payment) { return paymentBankAmount(payment.amount, payment.paymentMode); });
    var credit = Math.max(0, sum(db.sales, "balanceAmount") - sum(db.customerReturns, "balanceAdjustment"));
    return [
      { label: "Cash", value: cash, color: "#e12632" },
      { label: "Bank / Online", value: bank, color: "#6f7782" },
      { label: "Credit", value: credit, color: "#71070f" }
    ];
  }

  function getStockCategoryData() {
    var map = {};
    db.items.forEach(function (item) {
      var category = item.category || DEFAULT_ITEM_CATEGORY;
      if (!map[category]) {
        map[category] = 0;
      }
      map[category] += toNumber(item.currentQty) * toNumber(item.purchaseRate);
    });
    return objectChartRows(map, 8);
  }

  function getPartyBalanceChartData() {
    var rows = getDashboardPartyBalances().slice(0, 8).map(function (row) {
      return {
        label: row.partyName,
        value: row.balance
      };
    });
    return rows;
  }

  function objectChartRows(map, limit) {
    return Object.keys(map).map(function (key) {
      return { label: key, value: map[key] };
    }).filter(function (row) {
      return toNumber(row.value) > 0;
    }).sort(function (a, b) {
      return toNumber(b.value) - toNumber(a.value);
    }).slice(0, limit);
  }

  function renderLineChart(containerId, rows, options) {
    var container = document.getElementById(containerId);
    var max = Math.max.apply(null, rows.map(function (row) { return toNumber(row.value); }).concat([0]));
    if (!max) {
      renderChartEmpty(container, "No sales data for graph");
      return;
    }
    var width = 640;
    var height = 220;
    var pad = 30;
    var chartWidth = width - (pad * 2);
    var chartHeight = height - 56;
    var points = rows.map(function (row, index) {
      var x = pad + (rows.length === 1 ? 0 : (index * chartWidth / (rows.length - 1)));
      var y = pad + chartHeight - ((toNumber(row.value) / max) * chartHeight);
      return { x: x, y: y, row: row };
    });
    var line = points.map(function (point) {
      return point.x + "," + point.y;
    }).join(" ");
    var area = pad + "," + (pad + chartHeight) + " " + line + " " + (pad + chartWidth) + "," + (pad + chartHeight);
    var grid = [0, 0.5, 1].map(function (step) {
      var y = pad + chartHeight - (step * chartHeight);
      return "<line class=\"chart-grid\" x1=\"" + pad + "\" y1=\"" + y + "\" x2=\"" + (pad + chartWidth) + "\" y2=\"" + y + "\"></line>";
    }).join("");
    var dots = points.map(function (point) {
      return "<circle cx=\"" + point.x + "\" cy=\"" + point.y + "\" r=\"4\" fill=\"" + options.color + "\"><title>" + escapeHtml(point.row.label + ": " + options.valueFormatter(point.row.value)) + "</title></circle>";
    }).join("");
    var labels = rows.map(function (row, index) {
      if (index !== 0 && index !== rows.length - 1 && index % 4 !== 0) {
        return "";
      }
      var point = points[index];
      return "<text class=\"chart-label\" x=\"" + point.x + "\" y=\"205\" text-anchor=\"middle\">" + escapeHtml(row.label) + "</text>";
    }).join("");
    container.innerHTML = "<svg viewBox=\"0 0 " + width + " " + height + "\" role=\"img\" aria-label=\"Sales trend graph\">" +
      grid +
      "<polygon points=\"" + area + "\" fill=\"" + options.fill + "\"></polygon>" +
      "<polyline points=\"" + line + "\" fill=\"none\" stroke=\"" + options.color + "\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></polyline>" +
      dots + labels +
      "<text class=\"chart-value\" x=\"" + pad + "\" y=\"18\">" + escapeHtml(options.valueFormatter(max)) + "</text>" +
      "</svg>";
  }

  function renderBarChart(containerId, rows, options) {
    var container = document.getElementById(containerId);
    rows = rows.filter(function (row) { return toNumber(row.value) > 0; });
    if (!rows.length) {
      renderChartEmpty(container, "No data for graph");
      return;
    }
    var width = 640;
    var height = 220;
    var pad = 24;
    var max = Math.max.apply(null, rows.map(function (row) { return toNumber(row.value); }));
    var barAreaWidth = width - 230;
    var rowHeight = Math.max(22, Math.floor((height - 18) / rows.length));
    var bars = rows.map(function (row, index) {
      var y = 16 + (index * rowHeight);
      var barWidth = max ? Math.max(4, (toNumber(row.value) / max) * barAreaWidth) : 0;
      return "<text class=\"chart-label\" x=\"" + pad + "\" y=\"" + (y + 14) + "\">" + escapeHtml(shortLabel(row.label, 22)) + "</text>" +
        "<rect x=\"180\" y=\"" + y + "\" width=\"" + barWidth + "\" height=\"14\" rx=\"4\" fill=\"" + options.color + "\"><title>" + escapeHtml(row.label + ": " + options.valueFormatter(row.value)) + "</title></rect>" +
        "<text class=\"chart-value\" x=\"" + (190 + barWidth) + "\" y=\"" + (y + 12) + "\">" + escapeHtml(options.valueFormatter(row.value)) + "</text>";
    }).join("");
    container.innerHTML = "<svg viewBox=\"0 0 " + width + " " + height + "\" role=\"img\" aria-label=\"Bar graph\">" + bars + "</svg>";
  }

  function renderDonutChart(containerId, rows) {
    var container = document.getElementById(containerId);
    var total = sum(rows, "value");
    if (!total) {
      renderChartEmpty(container, "No payment data for graph");
      return;
    }
    var radius = 72;
    var circumference = 2 * Math.PI * radius;
    var offset = 0;
    var circles = rows.map(function (row) {
      var length = toNumber(row.value) / total * circumference;
      var circle = "<circle cx=\"120\" cy=\"110\" r=\"" + radius + "\" fill=\"none\" stroke=\"" + row.color + "\" stroke-width=\"28\" stroke-dasharray=\"" + length + " " + (circumference - length) + "\" stroke-dashoffset=\"" + (-offset) + "\" transform=\"rotate(-90 120 110)\"><title>" + escapeHtml(row.label + ": " + formatMoney(row.value)) + "</title></circle>";
      offset += length;
      return circle;
    }).join("");
    var legend = "<div class=\"chart-legend\">" + rows.map(function (row) {
      var percent = total ? Math.round(toNumber(row.value) / total * 100) : 0;
      return "<span class=\"legend-item\"><span class=\"legend-dot\" style=\"background:" + row.color + "\"></span>" + escapeHtml(row.label) + " " + percent + "%</span>";
    }).join("") + "</div>";
    container.innerHTML = "<svg viewBox=\"0 0 640 220\" role=\"img\" aria-label=\"Payment split graph\">" +
      circles +
      "<circle cx=\"120\" cy=\"110\" r=\"45\" fill=\"#fcfcfd\"></circle>" +
      "<text class=\"chart-value\" x=\"120\" y=\"106\" text-anchor=\"middle\">Total</text>" +
      "<text class=\"chart-value\" x=\"120\" y=\"126\" text-anchor=\"middle\">" + escapeHtml(formatCompactMoney(total)) + "</text>" +
      "<text class=\"chart-label\" x=\"245\" y=\"82\">Cash, bank, and credit split</text>" +
      "<text class=\"chart-value\" x=\"245\" y=\"108\">" + escapeHtml(formatMoney(total)) + "</text>" +
      "</svg>" + legend;
  }

  function renderChartEmpty(container, message) {
    if (container) {
      container.innerHTML = "<div class=\"chart-empty\">" + escapeHtml(message) + "</div>";
    }
  }

  function dateLabel(date) {
    return String(date.getDate()).padStart(2, "0") + "/" + String(date.getMonth() + 1).padStart(2, "0");
  }

  function localDateString(date) {
    return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }

  function formatCompactMoney(value) {
    var amount = toNumber(value);
    if (Math.abs(amount) >= 10000000) {
      return "Rs " + round(amount / 10000000) + "Cr";
    }
    if (Math.abs(amount) >= 100000) {
      return "Rs " + round(amount / 100000) + "L";
    }
    if (Math.abs(amount) >= 1000) {
      return "Rs " + round(amount / 1000) + "K";
    }
    return "Rs " + round(amount);
  }

  function shortLabel(value, limit) {
    var text = String(value || "");
    return text.length > limit ? text.slice(0, limit - 1) + "." : text;
  }

  function getLowStockItems() {
    return db.items.filter(function (item) {
      return toNumber(item.currentQty) <= LOW_STOCK_LIMIT;
    });
  }

  function getRecentActivity() {
    var rows = [];
    db.sales.forEach(function (sale) {
      rows.push({ date: sale.date, createdAt: sale.createdAt, type: "Sale", name: sale.customerName + " bought " + sale.itemName + " (" + sale.paymentMode + ")", amount: sale.totalAmount });
    });
    db.customerReturns.forEach(function (customerReturn) {
      rows.push({ date: customerReturn.date, createdAt: customerReturn.createdAt, type: "Return", name: customerReturn.customerName + " returned " + customerReturn.itemName, amount: customerReturn.totalAmount });
    });
    db.purchases.forEach(function (purchase) {
      rows.push({ date: purchase.date, createdAt: purchase.createdAt, type: "Purchase", name: purchase.supplierName + " sold " + purchase.itemName, amount: purchase.totalAmount });
    });
    db.customerPayments.forEach(function (payment) {
      rows.push({ date: payment.date, createdAt: payment.createdAt, type: "Customer payment", name: payment.customerName, amount: payment.amount });
    });
    db.supplierPayments.forEach(function (payment) {
      rows.push({ date: payment.date, createdAt: payment.createdAt, type: "Supplier payment", name: payment.supplierName, amount: payment.amount });
    });
    db.expenses.forEach(function (expense) {
      rows.push({ date: expense.date, createdAt: expense.createdAt, type: "Expense", name: expense.category + " - " + expense.description, amount: expense.amount });
    });
    return rows.sort(newestFirst).slice(0, 10);
  }

  function normalizeSalePayment(sale) {
    if (sale.cashReceived === undefined && sale.bankReceived === undefined) {
      if (isBankPaymentMode(sale.paymentMode)) {
        sale.cashReceived = 0;
        sale.bankReceived = toNumber(sale.paymentReceived);
      } else if (sale.paymentMode === "Credit") {
        sale.cashReceived = 0;
        sale.bankReceived = 0;
      } else {
        sale.cashReceived = toNumber(sale.paymentReceived);
        sale.bankReceived = 0;
      }
    }
    sale.cashReceived = toNumber(sale.cashReceived);
    sale.bankReceived = toNumber(sale.bankReceived);
    sale.paymentReceived = round(sale.cashReceived + sale.bankReceived);
    sale.balanceAmount = round(toNumber(sale.totalAmount) - sale.paymentReceived);
    sale.paymentMode = deriveSalePaymentMode(sale.cashReceived, sale.bankReceived, sale.balanceAmount);
  }

  function normalizeReturnRefund(customerReturn) {
    customerReturn.cashRefund = toNumber(customerReturn.cashRefund);
    customerReturn.bankRefund = toNumber(customerReturn.bankRefund);
    customerReturn.refundAmount = round(customerReturn.cashRefund + customerReturn.bankRefund);
    customerReturn.totalAmount = calculateReturnTotal(customerReturn.quantity, customerReturn.rate, customerReturn.deduction);
    customerReturn.balanceAdjustment = round(customerReturn.totalAmount - customerReturn.refundAmount);
    customerReturn.refundMode = deriveReturnRefundMode(customerReturn.cashRefund, customerReturn.bankRefund, customerReturn.balanceAdjustment);
    if (customerReturn.costAmount === undefined || customerReturn.profitImpact === undefined) {
      var sale = findById(db.sales, customerReturn.saleId);
      customerReturn.costAmount = toNumber(customerReturn.quantity) * getSaleUnitCost(sale || {});
      customerReturn.profitImpact = customerReturn.totalAmount - customerReturn.costAmount;
    }
  }

  function normalizeItemMasterRecord(item) {
    item.category = normalizeItemCategory(item.category);
    item.imageUrl = normalizeItemImageUrl(item.imageUrl || item.image || item.photoUrl || item.photo || item.picture);
    if (!item.imageUrl) {
      item.imageUrl = buildItemPlaceholderImage(item);
    }
  }

  function normalizeItemCategory(value) {
    return String(value || "").trim() || DEFAULT_ITEM_CATEGORY;
  }

  function normalizeItemImageUrl(value) {
    return String(value || "").trim();
  }

  function editableItemImageUrl(item) {
    var imageUrl = normalizeItemImageUrl(item && item.imageUrl);
    return isGeneratedItemImage(imageUrl) ? "" : imageUrl;
  }

  function isGeneratedItemImage(imageUrl) {
    return normalizeItemImageUrl(imageUrl).indexOf("data-generated-item-image") !== -1;
  }

  function getItemImageUrl(item) {
    var imageUrl = normalizeItemImageUrl(item && item.imageUrl);
    return imageUrl || buildItemPlaceholderImage(item || {});
  }

  function itemImageCell(row) {
    var fallback = buildItemPlaceholderImage(row);
    return "<div class=\"item-image-cell\"><img src=\"" + escapeAttr(getItemImageUrl(row)) + "\" data-fallback-src=\"" + escapeAttr(fallback) + "\" alt=\"" + escapeAttr((row.itemName || "Item") + " image") + "\"></div>";
  }

  function buildItemPlaceholderImage(item) {
    var title = item.itemName || item.category || "Item";
    var initials = itemImageInitials(title);
    var colors = ["#b80f1b", "#e12632", "#71070f", "#6f7782", "#25292f", "#9aa1aa"];
    var color = colors[Math.abs(hashString(title + "|" + (item.category || ""))) % colors.length];
    var svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"96\" height=\"96\" viewBox=\"0 0 96 96\" data-generated-item-image=\"true\">" +
      "<rect width=\"96\" height=\"96\" rx=\"16\" fill=\"" + color + "\"/>" +
      "<circle cx=\"72\" cy=\"24\" r=\"14\" fill=\"#fff\" opacity=\"0.18\"/>" +
      "<text x=\"48\" y=\"56\" text-anchor=\"middle\" fill=\"#fff\" font-family=\"Arial, Helvetica, sans-serif\" font-size=\"28\" font-weight=\"700\">" + initials + "</text>" +
      "</svg>";
    return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
  }

  function itemImageInitials(value) {
    var words = String(value || "Item").trim().split(/\s+/).filter(Boolean);
    var initials = words.slice(0, 2).map(function (word) {
      return word.charAt(0);
    }).join("").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return initials || "IT";
  }

  function hashString(value) {
    var hash = 0;
    var text = String(value || "");
    for (var i = 0; i < text.length; i += 1) {
      hash = ((hash << 5) - hash) + text.charCodeAt(i);
      hash |= 0;
    }
    return hash;
  }

  function getSaleCashReceived(sale) {
    normalizeSalePayment(sale);
    return toNumber(sale.cashReceived);
  }

  function getSaleBankReceived(sale) {
    normalizeSalePayment(sale);
    return toNumber(sale.bankReceived);
  }

  function paymentCashAmount(amount, mode) {
    return mode === "Cash" ? toNumber(amount) : 0;
  }

  function paymentBankAmount(amount, mode) {
    return isBankPaymentMode(mode) ? toNumber(amount) : 0;
  }

  function deriveReturnRefundMode(cashRefund, bankRefund, balanceAdjustment) {
    var cash = toNumber(cashRefund);
    var bank = toNumber(bankRefund);
    if (cash > 0 && bank > 0) {
      return "Cash + Bank refund";
    }
    if (cash > 0) {
      return "Cash refund";
    }
    if (bank > 0) {
      return "Bank refund";
    }
    return toNumber(balanceAdjustment) > 0 ? "Credit adjustment" : "No refund";
  }

  function deriveSalePaymentMode(cashReceived, bankReceived, balanceAmount) {
    var cash = toNumber(cashReceived);
    var bank = toNumber(bankReceived);
    if (cash > 0 && bank > 0) {
      return "Cash + Bank";
    }
    if (cash > 0) {
      return "Cash";
    }
    if (bank > 0) {
      return "Bank";
    }
    return toNumber(balanceAmount) > 0 ? "Credit" : "Credit";
  }

  function isBankPaymentMode(mode) {
    return ["Online", "Bank", "UPI", "Cash + Bank"].indexOf(mode) !== -1;
  }

  function hasBankMode(modes) {
    return modes.indexOf("Online") !== -1 || modes.indexOf("Bank") !== -1 || modes.indexOf("UPI") !== -1;
  }

  function calculateBillTotal(quantity, rate, labour, other, discount) {
    return round((toNumber(quantity) * toNumber(rate)) + toNumber(labour) + toNumber(other) - toNumber(discount));
  }

  function calculateReturnTotal(quantity, rate, deduction) {
    return Math.max(0, round((toNumber(quantity) * toNumber(rate)) - toNumber(deduction)));
  }

  function saleOptions() {
    return db.sales.slice().sort(newestFirst).map(function (sale) {
      return { value: sale.id, label: sale.id + " - " + sale.customerName + " - " + sale.itemName + " - " + formatNumber(sale.quantity) };
    });
  }

  function getReturnableQty(saleId, ignoreReturnId) {
    var sale = findById(db.sales, saleId);
    if (!sale) {
      return 0;
    }
    var returned = sum(db.customerReturns.filter(function (customerReturn) {
      return customerReturn.saleId === saleId && customerReturn.id !== ignoreReturnId;
    }), "quantity");
    return Math.max(0, toNumber(sale.quantity) - returned);
  }

  function getSaleUnitCost(sale) {
    if (!sale) {
      return 0;
    }
    var quantity = toNumber(sale.quantity);
    if (quantity > 0 && toNumber(sale.costAmount) > 0) {
      return toNumber(sale.costAmount) / quantity;
    }
    var item = findById(db.items, sale.itemId);
    return item ? toNumber(item.purchaseRate) : 0;
  }

  function buildLedgerSummary(type, partyId, rows) {
    var parties = type === "customer" ? db.customers : db.suppliers;
    var party = partyId ? findById(parties, partyId) : null;
    var balance = party ? toNumber(party.currentBalance) : sum(parties, "currentBalance");
    var balanceLabel = type === "customer" ? "Current receivable" : "Current payable";
    var partyLabel = party ? (type === "customer" ? party.customerName : party.supplierName) : "All parties";

    return [
      ["Party", partyLabel],
      ["Entries", rows.length],
      ["Debit", formatMoney(sum(rows, "debit"))],
      ["Credit", formatMoney(sum(rows, "credit"))],
      ["Cash payments", formatMoney(sum(rows, "cashAmount"))],
      ["Bank payments", formatMoney(sum(rows, "bankAmount"))],
      [balanceLabel, formatMoney(balance)]
    ];
  }

  function buildSummaryHtml(items) {
    if (!items.length) {
      return "";
    }
    return items.map(function (item) {
      return "<div class=\"summary-item\"><span>" + escapeHtml(item[0]) + "</span><strong>" + escapeHtml(item[1]) + "</strong></div>";
    }).join("");
  }

  function reportSummary(rows, amountKey, label) {
    return [
      [label || "Rows", rows.length],
      ["Total", formatMoney(sum(rows, amountKey))]
    ];
  }

  function partyOptions(rows, labelKey) {
    return rows.map(function (row) {
      return { value: row.id, label: row[labelKey] + " (" + row.id + ")" };
    });
  }

  function optionsFrom(values) {
    return values.map(function (value) {
      return { value: value, label: value };
    });
  }

  function mapById(rows) {
    var map = {};
    rows.forEach(function (row) {
      map[row.id] = row;
    });
    return map;
  }

  function findById(rows, id) {
    return rows.find(function (row) { return row.id === id; });
  }

  function upsert(rows, record) {
    var index = rows.findIndex(function (row) { return row.id === record.id; });
    if (index === -1) {
      rows.push(record);
    } else {
      rows[index] = record;
    }
  }

  function nextId(prefix, rows) {
    var max = 0;
    rows.forEach(function (row) {
      var match = String(row.id || "").match(/(\d+)$/);
      if (match) {
        max = Math.max(max, parseInt(match[1], 10));
      }
    });
    return prefix + "-" + pad(max + 1);
  }

  function pad(value) {
    return String(value).padStart(4, "0");
  }

  function today() {
    var date = new Date();
    var month = String(date.getMonth() + 1).padStart(2, "0");
    var day = String(date.getDate()).padStart(2, "0");
    return date.getFullYear() + "-" + month + "-" + day;
  }

  function addTimeOffset(value, milliseconds) {
    var time = value ? new Date(value).getTime() : Date.now();
    return new Date(time + milliseconds).toISOString();
  }

  function compareEvents(a, b) {
    var dateCompare = String(a.date || "").localeCompare(String(b.date || ""));
    if (dateCompare !== 0) {
      return dateCompare;
    }
    return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
  }

  function newestFirst(a, b) {
    var dateCompare = String(b.date || "").localeCompare(String(a.date || ""));
    if (dateCompare !== 0) {
      return dateCompare;
    }
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  }

  function toNumber(value) {
    var number = parseFloat(value);
    return Number.isFinite(number) ? number : 0;
  }

  function round(value) {
    return Math.round((toNumber(value) + Number.EPSILON) * 100) / 100;
  }

  function sum(rows, keyOrFunction) {
    return rows.reduce(function (total, row) {
      if (typeof keyOrFunction === "function") {
        return total + toNumber(keyOrFunction(row));
      }
      return total + toNumber(row[keyOrFunction]);
    }, 0);
  }

  function formatMoney(value) {
    return moneyFormatter.format(toNumber(value));
  }

  function formatNumber(value) {
    return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(toNumber(value));
  }

  function moneyCell(rowOrValue, key) {
    if (key) {
      return formatMoney(rowOrValue[key]);
    }
    return formatMoney(rowOrValue);
  }

  function numberCell(rowOrValue, key) {
    if (key) {
      if (rowOrValue[key] === "" || rowOrValue[key] === undefined || rowOrValue[key] === null) {
        return "";
      }
      return formatNumber(rowOrValue[key]);
    }
    if (typeof rowOrValue === "object") {
      return "";
    }
    return formatNumber(rowOrValue);
  }

  function getValue(id) {
    var element = document.getElementById(id);
    return element ? element.value : "";
  }

  function matches(row, query) {
    if (!query) {
      return true;
    }
    var text = Object.keys(row).map(function (key) {
      return row[key];
    }).join(" ").toLowerCase();
    return text.indexOf(String(query).toLowerCase()) !== -1;
  }

  function inDateRange(date, from, to) {
    if (!date) {
      return false;
    }
    if (from && date < from) {
      return false;
    }
    if (to && date > to) {
      return false;
    }
    return true;
  }

  function csvEscape(value) {
    var text = stripHtml(value === undefined || value === null ? "" : value);
    if (/[",\n]/.test(text)) {
      return "\"" + text.replace(/"/g, "\"\"") + "\"";
    }
    return text;
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function escapeAttr(value) {
    return escapeHtml(value);
  }

  function stripHtml(value) {
    return String(value === undefined || value === null ? "" : value).replace(/<[^>]*>/g, "");
  }

  function slug(value) {
    return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  }

  function updateSavedStatus(text) {
    var element = document.getElementById("lastSaved");
    if (element) {
      element.textContent = text;
    }
  }
})();
