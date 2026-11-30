<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * The unit a bill's wording is sold in, remembered with the item it turned out to be
 * (owner, 2026-11-30): a shop whose bill never prints "kg" is still selling by the kilo.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('bill_names') && !Schema::hasColumn('bill_names', 'unit')) {
            Schema::table('bill_names', function (Blueprint $table) {
                $table->string('unit', 40)->nullable();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('bill_names') && Schema::hasColumn('bill_names', 'unit')) {
            Schema::table('bill_names', function (Blueprint $table) {
                $table->dropColumn('unit');
            });
        }
    }
};
