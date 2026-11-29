<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Owner, 2026-11-30: "Shops takes different rates for different items". A shop's row for an item
 * may now be a commission (basis points of the selling price) instead of a fixed price.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('trade_price_list_entries', function (Blueprint $table) {
            if (!Schema::hasColumn('trade_price_list_entries', 'commission_bp')) {
                $table->unsignedInteger('commission_bp')->nullable();
            }
        });
    }

    public function down(): void
    {
        Schema::table('trade_price_list_entries', function (Blueprint $table) {
            $table->dropColumn('commission_bp');
        });
    }
};
