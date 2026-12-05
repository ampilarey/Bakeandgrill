<?php

declare(strict_types=1);

/*
|--------------------------------------------------------------------------
| Finance & Inventory API Routes
|--------------------------------------------------------------------------
| Invoices, Expenses, Finance Reports, Supplier Intelligence,
| Purchase Workflow, Inventory Categories, Unit Conversions, Forecasting.
|
| All routes require auth:sanctum + permission-based middleware (see individual route groups)
*/

// ─── Invoices ──────────────────────────────────────────────────────────────
Route::middleware(['auth:sanctum', 'permission:finance.invoices'])->prefix('invoices')->group(function () {
    Route::get('/', [App\Http\Controllers\Api\InvoiceController::class, 'index']);
    Route::post('/', [App\Http\Controllers\Api\InvoiceController::class, 'store']);
    // A customer's purchase order: keep the file, warn of a PO invoiced before, open the file again.
    // Static paths before /{id}.
    Route::post('/po-file', [App\Http\Controllers\Api\InvoicePoController::class, 'upload'])->middleware('throttle:30,1');
    Route::get('/po-check', [App\Http\Controllers\Api\InvoicePoController::class, 'check']);
    Route::get('/{id}/po-file', [App\Http\Controllers\Api\InvoicePoController::class, 'download'])->whereNumber('id');
    Route::get('/{id}', [App\Http\Controllers\Api\InvoiceController::class, 'show']);
    Route::patch('/{id}', [App\Http\Controllers\Api\InvoiceController::class, 'update']);
    Route::post('/{id}/mark-sent', [App\Http\Controllers\Api\InvoiceController::class, 'markSent']);
    Route::post('/{id}/mark-paid', [App\Http\Controllers\Api\InvoiceController::class, 'markPaid']);
    Route::post('/{id}/void', [App\Http\Controllers\Api\InvoiceController::class, 'voidInvoice']);
    Route::post('/{id}/credit-note', [App\Http\Controllers\Api\InvoiceController::class, 'createCreditNote']);
    Route::get('/{id}/pdf', [App\Http\Controllers\Api\InvoiceController::class, 'generatePdf']);
    Route::post('/{id}/send', [App\Http\Controllers\Api\InvoiceController::class, 'sendToCustomer']);
    Route::post('/from-order/{orderId}', [App\Http\Controllers\Api\InvoiceController::class, 'createFromOrder']);
    Route::post('/from-purchase/{purchaseId}', [App\Http\Controllers\Api\InvoiceController::class, 'createFromPurchase']);
});

// ─── Expenses ──────────────────────────────────────────────────────────────
Route::middleware(['auth:sanctum', 'permission:finance.expenses'])->prefix('expenses')->group(function () {
    Route::get('/', [App\Http\Controllers\Api\ExpenseController::class, 'index']);
    Route::post('/', [App\Http\Controllers\Api\ExpenseController::class, 'store']);
    Route::get('/categories', [App\Http\Controllers\Api\ExpenseController::class, 'categories']);
    Route::patch('/categories/{id}/budget', [App\Http\Controllers\Api\ExpenseController::class, 'updateCategoryBudget'])->whereNumber('id');
    Route::get('/summary', [App\Http\Controllers\Api\ExpenseController::class, 'summary']);
    // Static path before /{id}
    Route::get('/settings/purchase-auto', [App\Http\Controllers\Api\PurchaseExpenseSettingsController::class, 'show']);
    Route::patch('/settings/purchase-auto', [App\Http\Controllers\Api\PurchaseExpenseSettingsController::class, 'update']);
    Route::get('/{id}', [App\Http\Controllers\Api\ExpenseController::class, 'show'])->whereNumber('id');
    Route::patch('/{id}', [App\Http\Controllers\Api\ExpenseController::class, 'update'])->whereNumber('id');
    Route::delete('/{id}', [App\Http\Controllers\Api\ExpenseController::class, 'destroy'])->whereNumber('id');
    Route::post('/{id}/receipt', [App\Http\Controllers\Api\ExpenseController::class, 'uploadReceipt'])->whereNumber('id');
    Route::post('/{id}/approve', [App\Http\Controllers\Api\ExpenseController::class, 'approve'])->whereNumber('id');
});

// ─── Bank settlements (owner, 2026-09-07: "match actual money received") ───
Route::middleware(['auth:sanctum', 'permission:finance.settlements'])->prefix('settlements')->group(function () {
    Route::get('/card-qr', [App\Http\Controllers\Api\SettlementController::class, 'cardQr']);
    Route::get('/card-qr/{date}', [App\Http\Controllers\Api\SettlementController::class, 'cardQrDay'])->where('date', '\d{4}-\d{2}-\d{2}');
    Route::get('/transfers', [App\Http\Controllers\Api\SettlementController::class, 'transfers']);
    Route::get('/cash', [App\Http\Controllers\Api\SettlementController::class, 'cash']);
    Route::get('/cash/{date}', [App\Http\Controllers\Api\SettlementController::class, 'cashDay'])->where('date', '\d{4}-\d{2}-\d{2}');
    Route::get('/statements', [App\Http\Controllers\Api\SettlementController::class, 'imports']);
    Route::post('/statements', [App\Http\Controllers\Api\SettlementController::class, 'importStatement']);
    Route::delete('/statements/{id}', [App\Http\Controllers\Api\SettlementController::class, 'destroyImport'])->whereNumber('id');
    Route::post('/lines/{id}/match', [App\Http\Controllers\Api\SettlementController::class, 'matchTransfer'])->whereNumber('id');
    Route::post('/lines/{id}/unmatch', [App\Http\Controllers\Api\SettlementController::class, 'unmatchTransfer'])->whereNumber('id');
    Route::post('/lines/{id}/ignore', [App\Http\Controllers\Api\SettlementController::class, 'ignoreLine'])->whereNumber('id');
    Route::post('/lines/{id}/restore', [App\Http\Controllers\Api\SettlementController::class, 'restoreLine'])->whereNumber('id');
    Route::put('/cash/{date}', [App\Http\Controllers\Api\SettlementController::class, 'saveCashHandover']);
    Route::delete('/cash/{date}', [App\Http\Controllers\Api\SettlementController::class, 'deleteCashHandover']);
    // Each QR and card payment ticked against MPOS or the card slip (owner, 2026-10-28).
    Route::get('/payment-checks', [App\Http\Controllers\Api\PaymentCheckController::class, 'index']);
    Route::post('/payment-checks/bulk', [App\Http\Controllers\Api\PaymentCheckController::class, 'bulk']);
    Route::put('/payment-checks/start', [App\Http\Controllers\Api\PaymentCheckController::class, 'updateStart']);
    Route::post('/payment-checks/{id}', [App\Http\Controllers\Api\PaymentCheckController::class, 'mark'])->whereNumber('id');
    Route::delete('/payment-checks/{id}', [App\Http\Controllers\Api\PaymentCheckController::class, 'undo'])->whereNumber('id');
    Route::get('/settings', [App\Http\Controllers\Api\SettlementController::class, 'settings']);
    Route::patch('/settings', [App\Http\Controllers\Api\SettlementController::class, 'updateSettings']);
});

// ─── Finance Reports ───────────────────────────────────────────────────────
Route::middleware(['auth:sanctum', 'permission:reports.financial'])->prefix('reports/finance')->group(function () {
    Route::get('/profit-and-loss', [App\Http\Controllers\Api\FinanceReportController::class, 'profitAndLoss']);
    Route::get('/break-even', [App\Http\Controllers\Api\FinanceReportController::class, 'breakEven']);
    Route::get('/cash-flow', [App\Http\Controllers\Api\FinanceReportController::class, 'cashFlow']);
    Route::get('/tax', [App\Http\Controllers\Api\FinanceReportController::class, 'taxReport']);
    Route::prefix('gst')->group(function () {
        Route::get('/summary', [App\Http\Controllers\Api\GstReportController::class, 'summary']);
        Route::get('/output-statement', [App\Http\Controllers\Api\GstReportController::class, 'outputStatement']);
        Route::get('/input-statement', [App\Http\Controllers\Api\GstReportController::class, 'inputStatement']);
        Route::get('/to-claim', [App\Http\Controllers\Api\GstReportController::class, 'toClaim']);
        Route::get('/ledger', [App\Http\Controllers\Api\GstReportController::class, 'ledger']);
        Route::get('/reconciliation', [App\Http\Controllers\Api\GstReportController::class, 'reconciliation']);
        Route::post('/periods/{period}/lock', [App\Http\Controllers\Api\GstReportController::class, 'lockPeriod']);
        Route::post('/manual-adjustment', [App\Http\Controllers\Api\GstReportController::class, 'manualAdjustment']);
        Route::get('/export/summary.csv', [App\Http\Controllers\Api\GstReportController::class, 'exportSummary']);
        Route::get('/export/output-statement.xlsx', [App\Http\Controllers\Api\GstReportController::class, 'exportOutputXlsx']);
        Route::get('/export/input-statement.xlsx', [App\Http\Controllers\Api\GstReportController::class, 'exportInputXlsx']);
        Route::get('/export/ledger.csv', [App\Http\Controllers\Api\GstReportController::class, 'exportLedger']);
    });
    Route::get('/daily-summary', [App\Http\Controllers\Api\FinanceReportController::class, 'dailySummary']);
    Route::get('/monthly-sheet', [App\Http\Controllers\Api\FinanceReportController::class, 'monthlySheet']);
    Route::get('/spend-hub', [App\Http\Controllers\Api\FinanceReportController::class, 'spendHub']);
    Route::get('/accounts-payable', [App\Http\Controllers\Api\FinanceReportController::class, 'accountsPayable']);
    Route::get('/accounts-receivable', [App\Http\Controllers\Api\FinanceReportController::class, 'accountsReceivable']);
});

Route::middleware(['auth:sanctum', 'permission:reports.financial'])->get(
    '/reports/procurement',
    [App\Http\Controllers\Api\ProcurementReportController::class, 'show'],
);

// Price changes (owner, 2026-09-19): every item's last price against before.
// Whoever buys, or whoever reads the money reports, may look.
Route::middleware(['auth:sanctum', 'permission.any:suppliers.purchases,reports.financial'])->group(function () {
    Route::get('/purchasing/price-changes', [App\Http\Controllers\Api\PriceChangesController::class, 'index']);
    Route::get('/purchasing/price-changes/{itemId}', [App\Http\Controllers\Api\PriceChangesController::class, 'show'])->whereNumber('itemId');
});

// One supplier, everything bought from them (owner, 2026-09-20). The
// purchase orders themselves come from GET /purchases?supplier_id=.
Route::middleware(['auth:sanctum', 'permission.any:suppliers.purchases,suppliers.manage,reports.financial'])->group(function () {
    Route::get('/purchasing/suppliers/{id}/overview', [App\Http\Controllers\Api\SupplierProfileController::class, 'overview'])->whereNumber('id');
    Route::get('/purchasing/suppliers/{id}/items', [App\Http\Controllers\Api\SupplierProfileController::class, 'items'])->whereNumber('id');
    // What is owed to whom (owner, 2026-09-21).
    Route::get('/purchasing/payables', [App\Http\Controllers\Api\SupplierProfileController::class, 'payables']);
    // The orders that only look unpaid because tracking started after them
    // (owner, 2026-09-21: "still same"). Reading it is the same permission
    // as reading the card; clearing it needs the purchasing permission,
    // since it writes money against every one of them.
    Route::get('/purchasing/payables/legacy', [App\Http\Controllers\Api\LegacyPayablesController::class, 'show']);
});

Route::middleware(['auth:sanctum', 'permission:suppliers.purchases'])->group(function () {
    Route::post('/purchasing/payables/legacy/settle', [App\Http\Controllers\Api\LegacyPayablesController::class, 'settle']);
    // "I paid these": every order still showing as owed, for one shop or all of them.
    Route::post('/purchasing/payables/settle', [App\Http\Controllers\Api\PayablesSettleController::class, 'settle']);
});

// ─── Supplier Intelligence ─────────────────────────────────────────────────
Route::middleware(['auth:sanctum', 'permission:suppliers.manage'])->prefix('suppliers')->group(function () {
    // Static routes MUST come before parameterised /{id} routes
    Route::get('/performance', [App\Http\Controllers\Api\SupplierIntelligenceController::class, 'allPerformance']);
    Route::get('/price-comparison/{itemId}', [App\Http\Controllers\Api\SupplierIntelligenceController::class, 'priceComparison']);
    Route::post('/{id}/ratings', [App\Http\Controllers\Api\SupplierIntelligenceController::class, 'rate'])->whereNumber('id');
    Route::get('/{id}/ratings', [App\Http\Controllers\Api\SupplierIntelligenceController::class, 'ratings'])->whereNumber('id');
    Route::get('/{id}/performance', [App\Http\Controllers\Api\SupplierIntelligenceController::class, 'performance'])->whereNumber('id');
    Route::post('/{id}/performance/refresh', [App\Http\Controllers\Api\SupplierIntelligenceController::class, 'refreshCache'])->whereNumber('id');
    Route::get('/{id}/price-history/{itemId}', [App\Http\Controllers\Api\SupplierIntelligenceController::class, 'priceHistory'])->whereNumber('id');
});

// ─── Purchase Workflow ─────────────────────────────────────────────────────
Route::middleware(['auth:sanctum', 'permission:suppliers.purchases'])->prefix('purchases')->group(function () {
    Route::get('/suggest', [App\Http\Controllers\Api\PurchaseWorkflowController::class, 'autoSuggest']);
    Route::post('/from-suggest', [App\Http\Controllers\Api\PurchaseWorkflowController::class, 'createFromSuggest']);
    // What a shop usually sells us, so a manual order can be tapped together.
    Route::get('/frequent-items', [App\Http\Controllers\Api\SupplierFrequentItemsController::class, 'index']);
    // Every line bought in a window, flat, for narrowing by shop, brand or item.
    Route::get('/lines', [App\Http\Controllers\Api\PurchaseLinesController::class, 'index']);
    // Money out against an order (owner, 2026-09-21): part or whole, and undo.
    Route::post('/{id}/payment', [App\Http\Controllers\Api\PurchasePaymentController::class, 'store'])->whereNumber('id');
    Route::delete('/{id}/payment', [App\Http\Controllers\Api\PurchasePaymentController::class, 'destroy'])->whereNumber('id');
    Route::post('/{id}/approve', [App\Http\Controllers\Api\PurchaseWorkflowController::class, 'approve'])->whereNumber('id');
    // /reject is the old name for the same act, kept so nothing in flight breaks.
    Route::post('/{id}/reject', [App\Http\Controllers\Api\PurchaseWorkflowController::class, 'reject'])->whereNumber('id');
    Route::post('/{id}/cancel', [App\Http\Controllers\Api\PurchaseWorkflowController::class, 'cancel'])->whereNumber('id');
    Route::post('/{id}/receive', [App\Http\Controllers\Api\PurchaseWorkflowController::class, 'receive'])->whereNumber('id');
    /*
     * The way back out of a receipt. Same permission as cancelling and
     * deleting: whoever may close an order out may correct one that was
     * received in error, and the act is audited either way.
     */
    Route::post('/{id}/undo-receipt', [App\Http\Controllers\Api\PurchaseWorkflowController::class, 'undoReceipt'])->whereNumber('id');
});

// ─── Inventory Categories & Unit Conversions ───────────────────────────────
Route::middleware(['auth:sanctum', 'permission:inventory.categories'])->prefix('inventory-categories')->group(function () {
    Route::get('/', [App\Http\Controllers\Api\InventoryConfigController::class, 'indexCategories']);
    Route::post('/', [App\Http\Controllers\Api\InventoryConfigController::class, 'storeCategory']);
    Route::patch('/{id}', [App\Http\Controllers\Api\InventoryConfigController::class, 'updateCategory']);
});

Route::middleware(['auth:sanctum', 'permission:inventory.manage'])->prefix('unit-conversions')->group(function () {
    Route::get('/', [App\Http\Controllers\Api\InventoryConfigController::class, 'indexConversions']);
    Route::post('/', [App\Http\Controllers\Api\InventoryConfigController::class, 'storeConversion']);
    Route::delete('/{id}', [App\Http\Controllers\Api\InventoryConfigController::class, 'destroyConversion']);
});

/*
 * The packs an item is bought in — a Tray of 30 eggs, a Case of 210.
 *
 * Reading them is what the buying screen needs to offer a pack picker, so
 * whoever can raise a purchase order can list them. Defining them is stock
 * setup, so that stays with inventory.manage.
 */
Route::middleware(['auth:sanctum', 'permission.any:inventory.manage,suppliers.purchases'])
    ->get('/inventory/{itemId}/purchase-units', [App\Http\Controllers\Api\InventoryConfigController::class, 'indexPurchaseUnits']);

// Brand photos: anyone who can see stock can look one up (the buyer on a
// shop run needs it most); adding or removing one is an inventory job.
Route::middleware(['auth:sanctum', 'permission:inventory.view'])
    ->get('/inventory/{itemId}/brand-photos', [App\Http\Controllers\Api\InventoryBrandPhotoController::class, 'index'])
    ->whereNumber('itemId');

Route::middleware(['auth:sanctum', 'permission:inventory.manage'])->group(function () {
    // The item's own picture (owner, 2026-09-18: "not brand").
    Route::post('/inventory/{itemId}/photo', [App\Http\Controllers\Api\InventoryItemPhotoController::class, 'store'])
        ->whereNumber('itemId');
    Route::delete('/inventory/{itemId}/photo', [App\Http\Controllers\Api\InventoryItemPhotoController::class, 'destroy'])
        ->whereNumber('itemId');
    Route::post('/inventory/{itemId}/brand-photos', [App\Http\Controllers\Api\InventoryBrandPhotoController::class, 'store'])
        ->whereNumber('itemId');
    Route::delete('/inventory/{itemId}/brand-photos/{id}', [App\Http\Controllers\Api\InventoryBrandPhotoController::class, 'destroy'])
        ->whereNumber('itemId')->whereNumber('id');
    Route::post('/inventory/{itemId}/purchase-units', [App\Http\Controllers\Api\InventoryConfigController::class, 'storePurchaseUnit']);
    Route::patch('/inventory/{itemId}/purchase-units/{id}', [App\Http\Controllers\Api\InventoryConfigController::class, 'updatePurchaseUnit']);
    Route::delete('/inventory/{itemId}/purchase-units/{id}', [App\Http\Controllers\Api\InventoryConfigController::class, 'destroyPurchaseUnit']);
});

// ─── Forecasting ───────────────────────────────────────────────────────────
Route::middleware(['auth:sanctum', 'permission:reports.financial'])->prefix('forecasts')->group(function () {
    Route::get('/revenue', [App\Http\Controllers\Api\ForecastController::class, 'revenueForecast']);
    Route::get('/items', [App\Http\Controllers\Api\ForecastController::class, 'itemForecast']);
    Route::get('/trends', [App\Http\Controllers\Api\ForecastController::class, 'salesTrends']);
    Route::get('/inventory', [App\Http\Controllers\Api\ForecastController::class, 'inventoryForecast']);
    Route::get('/restock', [App\Http\Controllers\Api\ForecastController::class, 'restockIntelligence']);
});

// Applying suggested ROPs / preferred suppliers mutates inventory — requires inventory.manage
Route::middleware(['auth:sanctum', 'permission:inventory.manage'])->prefix('forecasts')->group(function () {
    Route::post('/restock/apply-rop', [App\Http\Controllers\Api\ForecastController::class, 'applySuggestedReorderPoints']);
    Route::post('/restock/apply-preferred', [App\Http\Controllers\Api\ForecastController::class, 'applySuggestedPreferredSuppliers']);
    Route::post('/restock/generate-request', [App\Http\Controllers\Api\ForecastController::class, 'generateRestockRequest']);
});

// An inventory item's other names: what shops and bills call it (owner, 2026-12-05). At the end of the
// file so no earlier line of the permission snapshot moves; the permissions are the stock screen's own.
Route::middleware(['auth:sanctum', 'permission:inventory.view'])
    ->get('/inventory/{itemId}/names', [App\Http\Controllers\Api\InventoryNamesController::class, 'index'])->whereNumber('itemId');
Route::middleware(['auth:sanctum', 'permission:inventory.manage'])->group(function () {
    Route::post('/inventory/{itemId}/names', [App\Http\Controllers\Api\InventoryNamesController::class, 'store'])->whereNumber('itemId');
    Route::delete('/inventory/{itemId}/names/{id}', [App\Http\Controllers\Api\InventoryNamesController::class, 'destroy'])->whereNumber('itemId')->whereNumber('id');
});
