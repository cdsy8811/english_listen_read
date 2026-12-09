<?php

namespace App\Support;

class TextbookMeta
{
    /** 学段：值与 App 约定一致，不要随意改。 */
    public const STAGES = [
        'primary' => '小学',
        'junior' => '初中',
        'senior' => '高中',
    ];

    /** 年级：3-12 分别对应三年级到高三。 */
    public const GRADES = [
        3 => '三年级',
        4 => '四年级',
        5 => '五年级',
        6 => '六年级',
        7 => '七年级',
        8 => '八年级',
        9 => '九年级',
        10 => '高一',
        11 => '高二',
        12 => '高三',
    ];

    public static function stageLabel(?string $stage): string
    {
        return self::STAGES[(string) $stage] ?? '未分组';
    }

    public static function gradeLabel(?int $grade): string
    {
        return self::GRADES[(int) $grade] ?? '未设置';
    }

    /** 学段对应的年级范围，供后台下拉与 App 筛选共用。 */
    public static function gradesForStage(string $stage): array
    {
        return match ($stage) {
            'primary' => [3, 4, 5, 6],
            'junior' => [7, 8, 9],
            'senior' => [10, 11, 12],
            default => array_keys(self::GRADES),
        };
    }
}
