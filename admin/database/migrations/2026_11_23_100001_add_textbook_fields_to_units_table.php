<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('units', function (Blueprint $table) {
            $table->string('publisher', 64)->default('')->after('title')->comment('出版社 / 教材版本');
            $table->string('grade', 32)->default('')->after('publisher')->comment('年级');
            $table->string('semester', 16)->default('')->after('grade')->comment('上册 / 下册 / 全一册');
        });
    }

    public function down(): void
    {
        Schema::table('units', function (Blueprint $table) {
            $table->dropColumn(['publisher', 'grade', 'semester']);
        });
    }
};
