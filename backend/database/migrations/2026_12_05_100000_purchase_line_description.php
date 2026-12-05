<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * A purchase line that is a charge, not stock (owner, 2026-12-05: a shop's bag charge on
 * the bill was read as a new item to stock). Such a line has no inventory item, so it
 * keeps its own words: "Woven fabric bag", "Delivery".
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('purchase_items', 'description')) {
            Schema::table('purchase_items', function (Blueprint $table) {
                $table->string('description')->nullable()->after('inventory_item_id');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('purchase_items', 'description')) {
            Schema::table('purchase_items', function (Blueprint $table) {
                $table->dropColumn('description');
            });
        }
    }
};
