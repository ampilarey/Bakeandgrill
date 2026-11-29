<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Owner, 2026-11-30: a shop that sells for us "should not see in the customer list. Its totally
 * different". A shop keeps a customer record underneath (one ledger for its bills and payments);
 * this marks the records that are a shop and nothing else, so customer screens leave them out.
 *
 * Marked here: every record a wholesale shop sits on that has never placed an order. A person
 * who buys from us and also has a shop stays a customer.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('customers', 'is_shop')) {
            Schema::table('customers', function (Blueprint $table) {
                $table->boolean('is_shop')->default(false)->index();
            });
        }

        $ids = DB::table('trade_accounts')
            ->whereNotNull('customer_id')
            ->whereNotIn('customer_id', DB::table('orders')->whereNotNull('customer_id')->select('customer_id'))
            ->pluck('customer_id');
        if ($ids->isNotEmpty()) {
            DB::table('customers')->whereIn('id', $ids)->update(['is_shop' => true]);
        }
    }

    public function down(): void
    {
        Schema::table('customers', function (Blueprint $table) {
            $table->dropColumn('is_shop');
        });
    }
};
