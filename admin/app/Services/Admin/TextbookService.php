<?php

namespace App\Services\Admin;

use App\Models\Textbook;
use App\Services\TextbookCatalogService;
use Illuminate\Http\Request;

class TextbookService extends TextbookCatalogService
{
    /** 后台列表：支持关键词、学段、年级、出版社筛选。 */
    public function list(Request $request)
    {
        $query = Textbook::query();

        $keyword = trim((string) $request->input('keyword', ''));
        if ($keyword !== '') {
            $query->where(function ($builder) use ($keyword) {
                $builder->where('title', 'like', '%'.$keyword.'%')
                    ->orWhere('publisher', 'like', '%'.$keyword.'%');
            });
        }

        $this->handleSearch($query, array_merge($request->all(), ['keyword' => null]));

        if (! $request->filled('sort_by')) {
            $query->reorder()->orderBy('grade')->orderBy('sort')->orderBy('id');
        }

        return $this->paginateQuery($query, $request, fn (Textbook $textbook) => $this->row($textbook));
    }

    public function create(array $data): Textbook
    {
        return Textbook::create([
            'stage' => (string) ($data['stage'] ?? 'primary'),
            'grade' => (int) ($data['grade'] ?? 3),
            'publisher' => trim((string) ($data['publisher'] ?? '')),
            'title' => trim((string) $data['title']),
            'semester' => trim((string) ($data['semester'] ?? '上册')),
            'cover' => (string) ($data['cover'] ?? ''),
            'sort' => (int) ($data['sort'] ?? 0),
            'enabled' => (int) ($data['enabled'] ?? 1) === 1 ? 1 : 0,
        ]);
    }

    public function update(Textbook $textbook, array $data): Textbook
    {
        $fields = ['stage', 'grade', 'publisher', 'title', 'semester', 'cover', 'sort', 'enabled'];
        foreach ($fields as $field) {
            if (! array_key_exists($field, $data)) {
                continue;
            }
            $textbook->{$field} = in_array($field, ['stage', 'publisher', 'title', 'semester', 'cover'], true)
                ? trim((string) $data[$field])
                : (int) $data[$field];
        }
        $textbook->enabled = (int) $textbook->enabled === 1 ? 1 : 0;
        $textbook->save();

        return $textbook->refresh();
    }

    public function delete(Textbook $textbook): void
    {
        $textbook->delete();
    }
}
