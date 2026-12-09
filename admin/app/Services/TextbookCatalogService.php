<?php

namespace App\Services;

use App\Models\Textbook;
use App\Models\TextbookPage;
use App\Support\TextbookMeta;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;

/** 课本目录的共享读取逻辑：后台与 App 共用行格式，避免字段口径漂移。 */
class TextbookCatalogService extends BaseService
{
    /** App 目录：只返回启用项，按学段 / 年级 / 排序输出。 */
    public function appList(Request $request): array
    {
        $query = Textbook::query()->where('enabled', 1);

        $stage = trim((string) $request->input('stage', ''));
        if ($stage !== '' && isset(TextbookMeta::STAGES[$stage])) {
            $query->where('stage', $stage);
        }

        $grade = (int) $request->input('grade', 0);
        if ($grade > 0) {
            $query->where('grade', $grade);
        }

        return $query
            ->orderByRaw("CASE stage WHEN 'primary' THEN 1 WHEN 'junior' THEN 2 WHEN 'senior' THEN 3 ELSE 4 END")
            ->orderBy('grade')
            ->orderBy('sort')
            ->orderBy('id')
            ->get()
            ->map(fn (Textbook $textbook) => $this->row($textbook))
            ->all();
    }

    public function row(Textbook $textbook): array
    {
        return [
            'id' => $textbook->id,
            'stage' => (string) $textbook->stage,
            'stage_label' => TextbookMeta::stageLabel($textbook->stage),
            'grade' => (int) $textbook->grade,
            'grade_label' => TextbookMeta::gradeLabel($textbook->grade),
            'publisher' => (string) $textbook->publisher,
            'title' => (string) $textbook->title,
            'semester' => (string) $textbook->semester,
            'cover' => (string) $textbook->cover,
            'sort' => (int) $textbook->sort,
            'enabled' => (int) $textbook->enabled,
            'book_key' => (string) $textbook->book_key,
            'page_count' => (int) $textbook->page_count,
            'published' => (int) $textbook->published,
            'has_content' => (int) $textbook->published === 1 && (int) $textbook->page_count > 0,
            'cover_url' => $this->fileUrl((string) ($textbook->cover_path ?: $textbook->cover)),
            'pdf_url' => $this->fileUrl((string) $textbook->pdf_path),
            'synced_at' => $textbook->synced_at?->format('Y-m-d H:i:s'),
            'created_at' => $textbook->created_at?->format('Y-m-d H:i:s'),
            'updated_at' => $textbook->updated_at?->format('Y-m-d H:i:s'),
        ];
    }

    /** 课本详情：元信息 + 逐页 URL，App 打开一本书时一次取完。 */
    public function detail(Textbook $textbook): array
    {
        $pages = $textbook->pages()
            ->orderBy('page_no')
            ->get()
            ->map(fn (TextbookPage $page) => [
                'page_no' => (int) $page->page_no,
                'url' => $this->fileUrl((string) $page->path),
                'width' => (int) $page->width,
                'height' => (int) $page->height,
                'bytes' => (int) $page->bytes,
            ])
            ->all();

        return [
            'textbook' => $this->row($textbook),
            'page_count' => count($pages),
            'pages' => $pages,
        ];
    }

    /** 后台录入的可能是外链，也可能是 public 磁盘里的相对路径，统一成可访问 URL。 */
    protected function fileUrl(string $path): string
    {
        $path = trim($path);
        if ($path === '') {
            return '';
        }
        if (preg_match('#^https?://#i', $path)) {
            return $path;
        }

        return Storage::disk('public')->url(ltrim($path, '/'));
    }
}
