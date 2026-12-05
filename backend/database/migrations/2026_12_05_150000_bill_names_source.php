<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Other names of an inventory item (owner, 2026-12-05: a bakery's receipt says "Kundi Big" for
 * bread crumbs). The names bills taught the system were kept already; now a person may type one
 * ahead of time, and the list says which is which.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (!Schema::hasColumn('bill_names', 'source')) {
            Schema::table('bill_names', function (Blueprint $table) {
                $table->string('source', 10)->default('learned')->after('uses');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasColumn('bill_names', 'source')) {
            Schema::table('bill_names', function (Blueprint $table) {
                $table->dropColumn('source');
            });
        }
    }
};
