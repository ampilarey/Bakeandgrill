<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Owner, 2026-11-30: a wholesale price that can be typed on a dish, and on each size (a large
 * pack is not sold wholesale at the small pack's price). Items already had the column.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('variants', 'wholesale_price_laar')) {
            Schema::table('variants', function (Blueprint $table) {
                $table->unsignedInteger('wholesale_price_laar')->nullable();
            });
        }
    }

    public function down(): void
    {
        Schema::table('variants', function (Blueprint $table) {
            $table->dropColumn('wholesale_price_laar');
        });
    }
};
