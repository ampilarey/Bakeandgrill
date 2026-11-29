<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Owner, 2026-11-30: "it might not be a % all the time… momo packs are 65/- they take 5/-". A
 * shop's row for an item may be an amount the shop keeps on each one sold.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('trade_price_list_entries', function (Blueprint $table) {
            if (!Schema::hasColumn('trade_price_list_entries', 'commission_laar')) {
                $table->unsignedInteger('commission_laar')->nullable();
            }
        });
    }

    public function down(): void
    {
        Schema::table('trade_price_list_entries', function (Blueprint $table) {
            $table->dropColumn('commission_laar');
        });
    }
};
