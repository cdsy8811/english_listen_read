<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * 课本正文（页面图 / PDF）落库字段。
 * 目录条目本身仍可只有元信息，未导入正文时 published=0。
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('textbooks', function (Blueprint $table) {
            $table->string('book_key', 64)->nullable()->after('title')->comment('存储目录名，ASCII，唯一');
            $table->string('page_dir', 500)->default('')->after('cover')->comment('public 磁盘下的相对目录');
            $table->string('cover_path', 500)->default('')->after('page_dir')->comment('封面相对路径');
            $table->string('pdf_path', 500)->default('')->after('cover_path')->comment('整本 PDF 相对路径');
            $table->unsignedInteger('page_count')->default(0)->after('pdf_path');
            $table->unsignedBigInteger('file_bytes')->default(0)->after('page_count')->comment('页面图总字节数');
            $table->string('source_article_id', 32)->default('')->after('file_bytes')->comment('抓取来源文章 ID');
            $table->string('source_url', 500)->default('')->after('source_article_id');
            $table->unsignedTinyInteger('published')->default(0)->after('source_url')->comment('1=正文已就绪');
            $table->timestamp('synced_at')->nullable()->after('published');

            $table->unique('book_key');
        });
    }

    public function down(): void
    {
        Schema::table('textbooks', function (Blueprint $table) {
            $table->dropUnique(['book_key']);
            $table->dropColumn([
                'book_key', 'page_dir', 'cover_path', 'pdf_path', 'page_count',
                'file_bytes', 'source_article_id', 'source_url', 'published', 'synced_at',
            ]);
        });
    }
};
