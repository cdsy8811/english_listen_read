<?php

namespace Database\Seeders;

use App\Models\Textbook;
use App\Support\TextbookMeta;
use Illuminate\Database\Seeder;

/**
 * 初始课本目录：只提供常用出版社的骨架，管理员可在「课本」页增删改。
 * 通过 updateOrCreate 幂等写入，重复执行不会产生重复行。
 */
class TextbookSeeder extends Seeder
{
    public function run(): void
    {
        $books = [
            ['人教版', [3, 4, 5, 6, 7, 8, 9], ['上册', '下册']],
            ['外研版', [3, 4, 5, 6, 7, 8, 9], ['上册', '下册']],
            ['人教版', [10, 11, 12], ['上册', '下册']],
        ];

        foreach ($books as [$publisher, $grades, $semesters]) {
            foreach ($grades as $grade) {
                $stage = match (true) {
                    $grade <= 6 => 'primary',
                    $grade <= 9 => 'junior',
                    default => 'senior',
                };

                foreach ($semesters as $index => $semester) {
                    $title = trim($publisher.' '.TextbookMeta::gradeLabel($grade).$semester);
                    Textbook::firstOrCreate(
                        [
                            'stage' => $stage,
                            'grade' => $grade,
                            'publisher' => $publisher,
                            'semester' => $semester,
                        ],
                        [
                            'title' => $title,
                            'cover' => '',
                            'sort' => $grade * 10 + $index,
                            'enabled' => 1,
                        ]
                    );
                }
            }
        }
    }
}
