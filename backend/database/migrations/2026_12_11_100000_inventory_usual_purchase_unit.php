<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * What an item usually arrives as (owner, 2026-12-11: "in the bill it will use higher units because we buy
 * larger quantities, but in the system we use small units"): the pack a bare quantity on a bill stands for.
 * Set by the first bill approved for the item, never typed.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('inventory_items', 'usual_purchase_unit_id')) {
            Schema::table('inventory_items', function (Blueprint $table) {
                $table->unsignedBigInteger('usual_purchase_unit_id')->nullable();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('inventory_items', 'usual_purchase_unit_id')) {
            Schema::table('inventory_items', function (Blueprint $table) {
                $table->dropColumn('usual_purchase_unit_id');
            });
        }
    }
};
