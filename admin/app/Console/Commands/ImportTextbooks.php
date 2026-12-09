<?php

namespace App\Console\Commands;

use App\Models\Textbook;
use App\Models\TextbookPage;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\File;

/**
 * 把 textbook-fetcher 抓下来的整本书导入后台：
 * 1) 页面图 / 封面 / PDF 复制到 storage/app/public/textbooks/{stage}/{grade}/{key}/；
 * 2) textbooks 表写入正文元信息（book_key / page_count / pdf_path / published）；
 * 3) textbook_pages 表重建逐页索引，App 端靠它拼图片 URL。
 *
 * 幂等：重复执行只覆盖变化的文件，页面索引整表重建。
 */
class ImportTextbooks extends Command
{
    protected $signature = 'app:import-textbooks
        {--source= : 抓取输出目录，默认 ../textbook-fetcher/data/books}
        {--only= : 只导入指定书名（抓取目录名，逗号分隔）}
        {--dry-run : 只打印计划，不复制文件、不写库}';

    protected $description = '把抓取好的电子课本导入后台存储与数据库';

    /**
     * 抓取目录名 => 课本元信息。
     * book_key 是存储目录名（ASCII、唯一），改动等于换 URL，别随便改。
     */
    private const BOOKS = [
        '2024秋人教精通版英语三年级上册' => [
            'key' => 'rjjt-3-1', 'stage' => 'primary', 'grade' => 3,
            'publisher' => '人教精通版', 'semester' => '上册', 'title' => '人教精通版 三年级上册',
        ],
        '2025秋季人教精通版英语四年级上册' => [
            'key' => 'rjjt-4-1', 'stage' => 'primary', 'grade' => 4,
            'publisher' => '人教精通版', 'semester' => '上册', 'title' => '人教精通版 四年级上册',
        ],
        '小学英语精通版四年级下册' => [
            'key' => 'rjjt-4-2', 'stage' => 'primary', 'grade' => 4,
            'publisher' => '人教精通版', 'semester' => '下册', 'title' => '人教精通版 四年级下册',
        ],
        '外研版初中英语七年级上册' => [
            'key' => 'wy-7-1', 'stage' => 'junior', 'grade' => 7,
            'publisher' => '外研版', 'semester' => '上册', 'title' => '外研版 七年级上册',
        ],
        '外研版初中英语七年级下册' => [
            'key' => 'wy-7-2', 'stage' => 'junior', 'grade' => 7,
            'publisher' => '外研版', 'semester' => '下册', 'title' => '外研版 七年级下册',
        ],
        '外研版初中英语八年级上册' => [
            'key' => 'wy-8-1', 'stage' => 'junior', 'grade' => 8,
            'publisher' => '外研版', 'semester' => '上册', 'title' => '外研版 八年级上册',
        ],
    ];

    private const PUBLISHERS = [
        '人教精通' => '人教精通版',
        '人教新起点' => '人教新起点版',
        '人教版' => '人教版',
        '外研版' => '外研版',
        '外研' => '外研版',
        '教科版' => '教科版',
        '重大版' => '重大版',
        '译林版' => '译林版',
        '北师大版' => '北师大版',
        '冀教版' => '冀教版',
        '湘少版' => '湘少版',
        '沪教牛津版' => '沪教牛津版',
        '闽教版' => '闽教版',
        '仁爱版' => '仁爱版',
    ];

    private const GRADE_WORDS = [
        '三年级' => 3, '四年级' => 4, '五年级' => 5, '六年级' => 6,
        '七年级' => 7, '八年级' => 8, '九年级' => 9,
        '高一' => 10, '高二' => 11, '高三' => 12,
    ];

    public function handle(): int
    {
        $source = rtrim((string) ($this->option('source') ?: base_path('../textbook-fetcher/data/books')), '/\\');
        if (! is_dir($source)) {
            $this->error("找不到抓取目录：{$source}");

            return self::FAILURE;
        }

        $only = array_values(array_filter(array_map('trim', explode(',', (string) $this->option('only')))));
        $dry = (bool) $this->option('dry-run');

        $dirs = array_values(array_filter(glob($source.'/*', GLOB_ONLYDIR) ?: [], 'is_dir'));
        if (! $dirs) {
            $this->error("{$source} 下没有书本目录");

            return self::FAILURE;
        }

        $rows = [];
        foreach ($dirs as $dir) {
            $slug = basename($dir);
            if ($only && ! in_array($slug, $only, true)) {
                continue;
            }
            if (! is_file($dir.'/book.json')) {
                $this->warn("跳过 {$slug}：没有 book.json");

                continue;
            }

            $meta = json_decode((string) file_get_contents($dir.'/book.json'), true) ?: [];
            $book = $this->resolve($slug);
            if ($book === null) {
                $this->warn("跳过 {$slug}：识别不出年级 / 册次，请补到 BOOKS 映射里");

                continue;
            }

            $result = $this->importBook($dir, $slug, $meta, $book, $dry);
            $rows[] = [$slug, $book['key'], $result['pages'], $result['dir'], $result['note']];
        }

        if (! $rows) {
            $this->warn('没有可导入的书');

            return self::SUCCESS;
        }

        $this->table(['抓取目录', 'book_key', '页数', '存储目录', '结果'], $rows);
        $this->info($dry ? 'dry-run：未写入任何文件或数据。' : '导入完成。');

        return self::SUCCESS;
    }

    /** 优先用显式映射，缺省时从书名里猜，猜不出返回 null。 */
    private function resolve(string $slug): ?array
    {
        if (isset(self::BOOKS[$slug])) {
            return self::BOOKS[$slug];
        }

        $grade = null;
        foreach (self::GRADE_WORDS as $word => $value) {
            if (str_contains($slug, $word)) {
                $grade = $value;
                break;
            }
        }
        if ($grade === null) {
            return null;
        }

        $publisher = '';
        foreach (self::PUBLISHERS as $word => $name) {
            if (str_contains($slug, $word)) {
                $publisher = $name;
                break;
            }
        }
        if ($publisher === '') {
            return null;
        }

        $semester = match (true) {
            str_contains($slug, '全一册') => '全一册',
            str_contains($slug, '下册') => '下册',
            default => '上册',
        };
        $stage = $grade <= 6 ? 'primary' : ($grade <= 9 ? 'junior' : 'senior');
        $gradeWord = array_search($grade, self::GRADE_WORDS, true);

        return [
            'key' => 'auto-'.substr(md5($slug), 0, 8),
            'stage' => $stage,
            'grade' => $grade,
            'publisher' => $publisher,
            'semester' => $semester,
            'title' => $publisher.' '.$gradeWord.$semester,
        ];
    }

    private function importBook(string $srcDir, string $slug, array $meta, array $book, bool $dry): array
    {
        $relDir = sprintf('textbooks/%s/%d/%s', $book['stage'], $book['grade'], $book['key']);
        $dstDir = storage_path('app/public/'.$relDir);

        $pages = $this->listPages($srcDir.'/pages');
        if (! $pages) {
            return ['pages' => 0, 'dir' => $relDir, 'note' => '没有页面图'];
        }

        $copied = 0;
        $bytes = 0;
        $pageRows = [];

        if (! $dry) {
            File::ensureDirectoryExists($dstDir.'/pages');
        }

        foreach ($pages as $i => $file) {
            $name = sprintf('%03d.jpg', $i + 1);
            $dst = $dstDir.'/pages/'.$name;
            $size = (int) filesize($file);
            $bytes += $size;

            if (! $dry && ! $this->copyIfChanged($file, $dst)) {
                $copied++;
            }

            $pageRows[] = [
                'page_no' => $i + 1,
                'path' => $relDir.'/pages/'.$name,
                'width' => (int) ($meta['pages'][$i]['width'] ?? 0),
                'height' => (int) ($meta['pages'][$i]['height'] ?? 0),
                'bytes' => $size,
            ];
        }

        // 封面取第 1 页，PDF 与 book.json 一起带上，方便人工核对与下载
        if (! $dry) {
            $this->copyIfChanged($pages[0], $dstDir.'/cover.jpg');
            foreach (glob($srcDir.'/*.pdf') ?: [] as $pdf) {
                $this->copyIfChanged($pdf, $dstDir.'/'.$book['key'].'.pdf');
            }
            if (is_file($srcDir.'/book.json')) {
                File::copy($srcDir.'/book.json', $dstDir.'/book.json');
            }
        }

        $hasPdf = (bool) glob($srcDir.'/*.pdf');

        if (! $dry) {
            $textbook = $this->upsertTextbook($book, $relDir, $hasPdf, count($pageRows), $bytes, $meta);
            $this->replacePages($textbook, $pageRows);
        }

        return [
            'pages' => count($pageRows),
            'dir' => $relDir,
            'note' => $dry
                ? '待导入'
                : ($copied > 0 ? "更新 {$copied} 张" : '已是最新').($hasPdf ? '' : '，无 PDF'),
        ];
    }

    /** @return list<string> 按文件名排序的 jpg 列表 */
    private function listPages(string $dir): array
    {
        $files = array_values(array_filter(
            glob($dir.'/*.jpg') ?: [],
            fn (string $f) => (bool) preg_match('/\d+\.jpg$/i', $f)
        ));
        usort($files, fn ($a, $b) => strcmp(basename($a), basename($b)));

        return $files;
    }

    /** 目标已存在且大小一致就跳过，返回 true 表示跳过了。 */
    private function copyIfChanged(string $src, string $dst): bool
    {
        if (File::exists($dst) && File::size($dst) === File::size($src)) {
            return true;
        }
        File::ensureDirectoryExists(dirname($dst));
        File::copy($src, $dst);

        return false;
    }

    private function upsertTextbook(array $book, string $relDir, bool $hasPdf, int $pageCount, int $bytes, array $meta): Textbook
    {
        // 先按 book_key 找；找不到再按「学段+年级+出版社+册次」认领后台已存在的目录行，避免重复条目
        $textbook = Textbook::withTrashed()->where('book_key', $book['key'])->first()
            ?: Textbook::withTrashed()
                ->where('stage', $book['stage'])
                ->where('grade', $book['grade'])
                ->where('publisher', $book['publisher'])
                ->where('semester', $book['semester'])
                ->first()
            ?: new Textbook;

        $textbook->fill([
            'stage' => $book['stage'],
            'grade' => $book['grade'],
            'publisher' => $book['publisher'],
            'title' => $book['title'],
            'semester' => $book['semester'],
            'book_key' => $book['key'],
            'page_dir' => $relDir,
            'cover_path' => $relDir.'/cover.jpg',
            'pdf_path' => $hasPdf ? $relDir.'/'.$book['key'].'.pdf' : '',
            'page_count' => $pageCount,
            'file_bytes' => $bytes,
            'source_article_id' => (string) ($meta['articleId'] ?? ''),
            'source_url' => (string) ($meta['sourceUrl'] ?? ''),
            'published' => $pageCount > 0 ? 1 : 0,
            'synced_at' => now(),
            'deleted_at' => null,
        ]);
        if (! $textbook->exists) {
            $textbook->sort = $textbook->sort ?: $book['grade'] * 10;
            $textbook->enabled = 1;
        }
        $textbook->save();

        return $textbook->refresh();
    }

    private function replacePages(Textbook $textbook, array $rows): void
    {
        // 唯一索引包含软删除行，必须物理删除后重建
        TextbookPage::where('textbook_id', $textbook->id)->forceDelete();

        foreach (array_chunk($rows, 200) as $chunk) {
            $now = now();
            TextbookPage::insert(array_map(
                fn (array $row) => $row + ['textbook_id' => $textbook->id, 'created_at' => $now, 'updated_at' => $now],
                $chunk
            ));
        }
    }
}
